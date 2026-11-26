// @integration — needs Docker. Samba AD + Keycloak, realm applied from infra/keycloak/realm by
// keycloak-config-cli; logins go through the real browser flow. T-008, AT-02.
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminApi, createLocalUser, userId, type AdminApi } from './admin-api.ts';
import {
  browserLogin,
  decodeJwt,
  openLoginPage,
  type LoginOutcome,
  type OidcClient,
} from './browser-login.ts';
import { secret, startRealmStack, type RealmStack } from './stack.ts';

disableRyukOnWindows();

let stack: RealmStack;
let admin: AdminApi;
let web: OidcClient;

beforeAll(async () => {
  stack = await startRealmStack();
  admin = adminApi(stack.keycloakUrl, stack.secrets.adminPassword);
  web = {
    issuer: `${stack.keycloakUrl}/realms/lavin`,
    clientId: 'lavin-web',
    clientSecret: stack.secrets.webClientSecret,
    redirectUri: 'http://localhost:3000/auth/callback',
  };
}, 900_000);

afterAll(async () => {
  await stack?.stop();
});

function claims(outcome: LoginOutcome): Record<string, unknown> {
  if (outcome.kind !== 'tokens') throw new Error(`expected tokens, got ${outcome.kind}`);
  return decodeJwt(outcome.accessToken);
}

function realmRoles(tokenClaims: Record<string, unknown>): string[] {
  return (tokenClaims['realm_access'] as { roles: string[] } | undefined)?.roles ?? [];
}

async function tokenRequest(fields: Record<string, string>): Promise<Record<string, string>> {
  const response = await fetch(`${web.issuer}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams(fields),
  });
  return (await response.json()) as Record<string, string>;
}

describe('realm lavin', () => {
  it('serves a Persian right-to-left login page with the lavin theme', async () => {
    const html = await openLoginPage(web);
    expect(html).toMatch(/<html[^>]*lang="fa"[^>]*dir="rtl"/);
    expect(html).toMatch(/login\/lavin\/css\/lavin\.css/);
  });

  it('AD user login issues a token with tenant_id, AD groups and audience lavin-api', async () => {
    const outcome = await browserLogin(web, {
      username: 'ad.sales1',
      password: stack.secrets.adUserPassword,
    });
    const token = claims(outcome);
    expect(token['tenant_id']).toBe(stack.secrets.tenantId);
    expect(token['groups']).toEqual(['lavin-sales']);
    expect([token['aud']].flat()).toContain('lavin-api');
  });

  it('local user login issues a token with tenant_id', async () => {
    const password = secret();
    const tenantId = stack.secrets.tenantId;
    await createLocalUser(admin, { username: 'local.agent', password, tenantId });
    const token = claims(await browserLogin(web, { username: 'local.agent', password }));
    expect(token['tenant_id']).toBe(tenantId);
    expect(token['preferred_username']).toBe('local.agent');
  });

  it('admin without OTP cannot log in: browser flow demands enrolment, password grant refused', async () => {
    const password = secret();
    await createLocalUser(admin, {
      username: 'local.sysadmin',
      password,
      tenantId: stack.secrets.tenantId,
      realmRoles: ['system_admin'],
    });
    const outcome = await browserLogin(web, { username: 'local.sysadmin', password });
    expect(outcome.kind).toBe('otp-enrolment-required');
    const user = { username: 'local.sysadmin', password, grant_type: 'password' };
    const viaWeb = await tokenRequest({
      ...user,
      client_id: 'lavin-web',
      client_secret: stack.secrets.webClientSecret,
    });
    const viaAdminCli = await tokenRequest({ ...user, client_id: 'admin-cli' });
    expect([viaWeb['error'], viaAdminCli['error']]).toEqual([
      'unauthorized_client',
      'unauthorized_client',
    ]);
  });

  it('service account token carries tenant_id and audience lavin-api', async () => {
    const response = await tokenRequest({
      grant_type: 'client_credentials',
      client_id: 'lavin-worker',
      client_secret: stack.secrets.workerClientSecret,
    });
    const token = decodeJwt(response['access_token'] ?? '');
    expect(token['tenant_id']).toBe(stack.secrets.tenantId);
    expect([token['aud']].flat()).toContain('lavin-api');
  });

  it('AT-02 AD down: break-glass logs in with OTP and the login event is recorded', async () => {
    const breakGlassId = await userId(admin, 'breakglass');
    const password = stack.secrets.breakGlassPassword;
    await stack.samba.stop();

    const adUser = await browserLogin(web, {
      username: 'ad.sales1',
      password: stack.secrets.adUserPassword,
    });
    expect(adUser.kind).toBe('failed');

    // First login enrols OTP (MFA is mandatory for super_admin); later logins must present it.
    const enrolled = await browserLogin(web, { username: 'breakglass', password, enrolTotp: true });
    expect(realmRoles(claims(enrolled))).toContain('super_admin');
    expect(claims(enrolled)['tenant_id']).toBe(stack.secrets.tenantId);
    const totpSecret = enrolled.kind === 'tokens' ? enrolled.totpSecret : undefined;
    expect(await browserLogin(web, { username: 'breakglass', password })).toEqual({
      kind: 'otp-required',
    });
    const withOtp = await browserLogin(web, {
      username: 'breakglass',
      password,
      totpStepOffset: 1,
      ...(totpSecret ? { totpSecret } : {}),
    });
    expect(withOtp.kind).toBe('tokens');

    const events = await admin.get<{ type: string; userId: string }[]>(
      `/events?type=LOGIN&user=${breakGlassId}`,
    );
    expect(events.length).toBe(2);
  });
});
