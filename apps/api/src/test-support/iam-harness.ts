// Stack of the T-347 integration test (not exported): Keycloak with the test AD, a GreenMail on
// its network, Postgres with the real permission matrix, Valkey access cache, the iam routes, and
// the helpers the test uses on them.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createAuthorizer, onAuthzChanged, parseMatrix, seedMatrix } from '@lavin/authz';
import type { EventEnvelope, EventHandler } from '@lavin/events';
import { CATALOG, kekFromBytes, syncDefinitions, type Kek } from '@lavin/settings';
import {
  createTestIssuer,
  MIGRATIONS_DIR,
  startGreenMail,
  startLavinDatabase,
  startValkey,
  withClient,
  type TestIssuer,
  type TestPerson,
} from '@lavin/test-kit';
import type { InjectOptions } from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import { migrate } from '../../../../tools/db-migrate/src/index.ts';
import { startRealmStack } from '../../../../tools/keycloak-realm/src/stack.ts';
import { buildApp } from '../app.ts';
import { createAuditStore } from '../modules/audit/index.ts';
import { iamRoutes, onMailChanged } from '../modules/iam/index.ts';
import { syncOrganization } from '../modules/orgs/index.ts';
import { deliverAuthzChange, seedIamTenants } from './iam.ts';
import { eitherVerifier, MAIL_HOST } from './iam-accounts.ts';

export const MAIL_FROM = 'lavin@lavin.test';
export type Who = TestPerson | { headers: Record<string, string> };
export type AccountsHarness = Awaited<ReturnType<typeof startAccountsHarness>>;

async function startServices() {
  const [stack, database, valkey] = await Promise.all([
    startRealmStack(),
    startLavinDatabase(),
    startValkey(),
  ]);
  const mail = await startGreenMail([MAIL_FROM], { network: stack.network, alias: MAIL_HOST });
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (tx) => {
    await migrate(tx, MIGRATIONS_DIR);
    await seedMatrix(tx, matrix);
  });
  const pool = new pg.Pool(database.app);
  await syncDefinitions(pool, CATALOG);
  const cache = new Redis({ host: valkey.host, port: valkey.port, password: valkey.password });
  const stop = async () => {
    await pool.end();
    cache.disconnect();
    // The mail server is on the stack's network: stop it first, or removing the network fails.
    await mail.stop();
    await Promise.all([stack.stop(), database.container.stop(), valkey.stop()]);
  };
  return { stack, mail, pool, cache, stop };
}

type Services = Awaited<ReturnType<typeof startServices>>;
type Seed = Awaited<ReturnType<typeof seedIamTenants>>;

/** Reads of the database and Keycloak the assertions use. */
function probes(services: Services) {
  const { stack, pool } = services;
  return {
    realmRoles: async (sub: string) =>
      ((await stack.directory.roles(sub)) as { name: string }[]).map((item) => item.name),
    samba: async (...args: string[]) =>
      (await stack.samba.exec(['samba-tool', 'group', ...args])).exitCode,
    auditRows: async (action: string) =>
      (
        await pool.query<{ entity_id: string | null; changes: Record<string, unknown> }>(
          `SELECT entity_id, changes FROM logs.audit_event
            WHERE action = $1 AND outcome = 'success' ORDER BY seq`,
          [action],
        )
      ).rows,
    subjectOf: async (userId: string) =>
      String(
        (await pool.query('SELECT keycloak_sub FROM orgs.user_profile WHERE id = $1', [userId]))
          .rows[0]?.keycloak_sub,
      ),
  };
}

/** Delivers a `setting.changed.v1` of notify.email_account to the mail consumer. */
async function mailSettingChanged(services: Services, input: { kek: Kek; tenantId: string }) {
  const changed = {
    event_type: 'setting.changed.v1',
    tenant_id: input.tenantId,
    payload: { key: 'notify.email_account' },
  } as unknown as EventEnvelope;
  const { pool, stack } = services;
  const client = await pool.connect();
  try {
    await onMailChanged({ pool, directory: stack.directory, ...input })(changed, client);
  } finally {
    client.release();
  }
}

async function startApp(services: Services, issuer: TestIssuer) {
  const { pool, stack } = services;
  const audit = createAuditStore(pool);
  const authorizer = createAuthorizer({ db: pool, cache: services.cache });
  const app = await buildApp({
    verifyToken: eitherVerifier(issuer, stack),
    authorizer: { access: (principal) => authorizer.access(principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [iamRoutes({ pool, audit, directory: stack.directory })],
  });
  return { app, authorizer };
}

function requests(services: Services, started: Awaited<ReturnType<typeof startApp>>, seed: Seed) {
  const call = (who: Who, options: InjectOptions) =>
    started.app.inject({ ...options, url: `/api/v1${String(options.url)}`, headers: who.headers });
  const deliver = (handler: EventHandler, aggregateId: string) =>
    deliverAuthzChange(services.pool, handler, aggregateId);
  return {
    call,
    deliver,
    dropCache: (aggregateId: string) => deliver(onAuthzChanged(started.authorizer), aggregateId),
    permissions: async (who: Who) =>
      ((await call(who, { url: '/me' })).json() as { permissions: Record<string, string> })
        .permissions,
    roleIds: async () => {
      const view = await call(seed.people.superAdmin, { url: '/admin/group-mappings' });
      const body = view.json() as { choices: { roles: { id: string; key: string }[] } };
      return Object.fromEntries(body.choices.roles.map((role) => [role.key, role.id]));
    },
  };
}

export async function startAccountsHarness() {
  const services = await startServices();
  const issuer = await createTestIssuer();
  const seed = await seedIamTenants({ pool: services.pool, stack: services.stack, issuer });
  const started = await startApp(services, issuer);
  const kek = kekFromBytes(Buffer.alloc(32, 9));
  return {
    ...services,
    ...probes(services),
    ...requests(services, started, seed),
    seed,
    kek,
    mailSettingChanged: () => mailSettingChanged(services, { kek, tenantId: seed.tenant }),
    /** The directory sync; it retires the seeded test-issuer people, who are then put back. */
    syncDirectory: async () => {
      await syncOrganization(services.pool, services.stack.directory, seed.tenant);
      const seeded = Object.values(seed.people).map((person) => person.id);
      await services.pool.query(
        'UPDATE orgs.user_profile SET directory_active = true WHERE id = ANY($1::uuid[])',
        [seeded],
      );
    },
    stop: async () => {
      await started.app.close();
      await services.stop();
    },
  };
}
