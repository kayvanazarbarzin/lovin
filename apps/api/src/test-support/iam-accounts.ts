// Helpers of the T-347 integration test (not exported): the notification e-mail account on a
// GreenMail that Keycloak reaches on the stack network, Keycloak browser sign-in as lavin-web,
// and a token verifier that accepts both test-issuer and Keycloak tokens.
import { randomUUID } from 'node:crypto';
import { NOTIFY_EMAIL_ACCOUNT, storeSecret, type Kek } from '@lavin/settings';
import { GREENMAIL_PASSWORD, type TestIssuer } from '@lavin/test-kit';
import type pg from 'pg';
import {
  browserLogin,
  type LoginInput,
} from '../../../../tools/keycloak-realm/src/browser-login.ts';
import type { RealmStack } from '../../../../tools/keycloak-realm/src/stack.ts';
import { createTokenVerifier, type VerifyToken } from '../auth.ts';

export const MAIL_HOST = 'mail.lavin.test';
const VERIFIED_TEXT = { text: { supported: true, verified_at: '2026-12-01T00:00:00Z' } };

/** Active e-mail channel account on GreenMail (as T-112 stores it), named by notify.email_account. */
export async function notifyMailAccount(
  db: { pool: pg.Pool; kek: Kek },
  input: { tenant: string; from: string },
) {
  const { pool, kek } = db;
  const server = (port: number) => ({
    host: MAIL_HOST,
    port,
    secure: false,
    user: input.from,
    password: GREENMAIL_PASSWORD,
  });
  const settings = { from: input.from, smtp: server(3025), imap: server(3143) };
  const tenantId = input.tenant;
  await storeSecret(pool, kek, { tenantId, name: 'chnl.email_notify' }, JSON.stringify(settings));
  await storeSecret(pool, kek, { tenantId, name: 'chnl.email_notify_unsub' }, randomUUID());
  const id = randomUUID();
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref,
       webhook_secret_ref, mode, capabilities, status)
     SELECT $1, $2, 'email', $3, 'اعلان', c.id, w.id, 'polling', $4, 'active'
       FROM conf.secret_ref c, conf.secret_ref w
      WHERE c.tenant_id = $2 AND c.name = 'chnl.email_notify'
        AND w.tenant_id = $2 AND w.name = 'chnl.email_notify_unsub'`,
    [id, tenantId, `email-${randomUUID()}`, VERIFIED_TEXT],
  );
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4)`,
    [NOTIFY_EMAIL_ACCOUNT, tenantId, JSON.stringify(id), randomUUID()],
  );
  return id;
}

export function keycloakLogin(stack: RealmStack, input: LoginInput) {
  return browserLogin(
    {
      issuer: stack.keycloakUrl + '/realms/lavin',
      clientId: 'lavin-web',
      clientSecret: stack.secrets.webClientSecret,
      redirectUri: 'http://localhost:3000/auth/callback',
    },
    input,
  );
}

/** Test-issuer people (seeded admins) and real Keycloak sign-ins (AD and new local users). */
export function eitherVerifier(issuer: TestIssuer, stack: RealmStack): VerifyToken {
  const fromIssuer = createTokenVerifier(
    { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
    async () => issuer.publicKey,
  );
  const realm = stack.keycloakUrl + '/realms/lavin';
  const fromKeycloak = createTokenVerifier({
    issuer: realm,
    audience: 'lavin-api',
    jwksUrl: realm + '/protocol/openid-connect/certs',
  });
  return async (token) => {
    const verified = await fromIssuer(token);
    return verified.ok ? verified : fromKeycloak(token);
  };
}
