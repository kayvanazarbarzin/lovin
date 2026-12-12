// Shared backend pieces of the browser tests: a migrated Lavin DB seeded with the real permission
// matrix, and the Core API in-process with the given modules, verifying real Keycloak tokens of
// the `lavin` realm.
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import {
  buildApp,
  createAuditStore,
  createTokenVerifier,
  createTranslationCache,
  localeRoutes,
  loginAuthorizer,
  translationRoutes,
  userLocale,
  weekStart,
} from '@lavin/api';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { isFeatureEnabled } from '@lavin/settings';
import { MIGRATIONS_DIR, startLavinDatabase, withClient } from '@lavin/test-kit';
import type pg from 'pg';
import { migrate } from '../../../../tools/db-migrate/src/index.ts';

export async function startDatabase() {
  const database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  return database;
}

export type Modules = NonNullable<Parameters<typeof buildApp>[0]['modules']>;
export type Audit = ReturnType<typeof createAuditStore>;

export async function startApi(
  pool: pg.Pool,
  keycloakUrl: string,
  modules: (audit: Audit) => Modules,
) {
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
      // No cache to drop: access is loaded on every request.
      invalidate: async () => undefined,
    }),
    audit,
    readiness: {},
    issuer,
    // As in server.ts: GET /me resolves the UI language, PUT /me/locale stores the choice and
    // /translations/{locale} gives the tenant's text overrides read on every page load.
    resolveLocale: (access) => userLocale(pool, access),
    resolveWeekStart: (access) => weekStart(pool, access.tenantId),
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    modules: [
      localeRoutes({ pool, audit }),
      translationRoutes({ pool, audit, cache: createTranslationCache(pool) }),
      ...modules(audit),
    ],
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  return { app, url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}` };
}
