// The Core API with every module (`contractModules`, as `pnpm openapi:diff` mounts them) for the
// ZAP scan (T-417): real Keycloak token checks, listening on all interfaces so the ZAP container
// reaches it through host.docker.internal.
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import {
  buildApp,
  contractModules,
  createAuditStore,
  createTokenVerifier,
  loginAuthorizer,
  userLocale,
  weekStart,
} from '@lavin/api';
import { loadAccess } from '@lavin/authz';
import { kekFromBytes } from '@lavin/settings';
import type pg from 'pg';

export async function startScanApi(pool: pg.Pool, keycloakUrl: string) {
  const issuer = `${keycloakUrl}/realms/lavin`;
  const audit = createAuditStore(pool);
  const app = await buildApp({
    verifyToken: createTokenVerifier({
      issuer,
      audience: 'lavin-api',
      jwksUrl: `${issuer}/protocol/openid-connect/certs`,
    }),
    authorizer: loginAuthorizer(pool, {
      access: async (principal, beforeLoad) => {
        await beforeLoad?.();
        return loadAccess(pool, principal);
      },
      invalidate: async () => undefined,
    }),
    audit,
    readiness: {},
    issuer,
    resolveLocale: (access) => userLocale(pool, access),
    resolveWeekStart: (access) => weekStart(pool, access.tenantId),
    modules: contractModules({ pool, audit, kek: kekFromBytes(randomBytes(32)) }),
  });
  await app.listen({ host: '0.0.0.0', port: 0 });
  const port = (app.server.address() as AddressInfo).port;
  return { app, port, url: `http://127.0.0.1:${port}` };
}
