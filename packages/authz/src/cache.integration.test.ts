// @integration — needs Docker. Valkey cache + `authz.changed` invalidation through the real event
// path (outbox → relay → NATS JetStream → consumer), on a migrated PostgreSQL.
import { randomBytes, randomUUID } from 'node:crypto';
import { migrate } from '@lavin/db-migrate';
import {
  connectEventBus,
  consume,
  createEvent,
  jetStreamPublisher,
  relayBatch,
  writeOutbox,
  type EventBus,
} from '@lavin/events';
import {
  disableRyukOnWindows,
  freePort,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startOnFreePorts,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import { Redis } from 'ioredis';
import pg from 'pg';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTHZ_CHANGED_EVENT,
  createAuthorizer,
  hasPermission,
  onAuthzChanged,
  type AuthzPrincipal,
} from './index.ts';

disableRyukOnWindows();

const VALKEY_IMAGE =
  'valkey/valkey:8.1.12-alpine@sha256:9971099af41c36e887aabdfe22b80c0fe45df949163dfc9cb434febc57cfc3fc';
const NATS_IMAGE =
  'nats:2.10.29-alpine@sha256:b83efabe3e7def1e0a4a31ec6e078999bb17c80363f881df35edc70fcb6bb927';
const TENANT = randomUUID();
const USER = randomUUID();
const PERMISSION = 'crm.lead.view';
const principal: AuthzPrincipal = {
  kind: 'user',
  subject: 'kc-user',
  tenantId: TENANT,
  groups: [],
};
const valkeyPassword = randomBytes(16).toString('hex');

let database: LavinDatabase;
let valkeyContainer: StartedTestContainer;
let natsContainer: StartedTestContainer;
let appPool: pg.Pool;
let valkey: Redis;
let bus: EventBus;
let roleId: string;

async function startValkey(): Promise<void> {
  valkeyContainer = await startOnFreePorts(async () =>
    new GenericContainer(VALKEY_IMAGE)
      .withCommand(['valkey-server', '--requirepass', valkeyPassword])
      .withExposedPorts({ container: 6379, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start(),
  );
  valkey = new Redis({
    host: valkeyContainer.getHost(),
    port: valkeyContainer.getMappedPort(6379),
    password: valkeyPassword,
    enableOfflineQueue: false,
    lazyConnect: true,
  });
  await valkey.connect();
}

async function startNats(): Promise<void> {
  natsContainer = await startOnFreePorts(async () =>
    new GenericContainer(NATS_IMAGE)
      .withCommand(['-js'])
      .withExposedPorts({ container: 4222, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Server is ready/))
      .start(),
  );
  bus = await connectEventBus({
    servers: `${natsContainer.getHost()}:${natsContainer.getMappedPort(4222)}`,
  });
}

/** Tenant, one user profile and a tenant role holding one permission; no binding yet. */
async function prepareDatabase(): Promise<void> {
  database = await startLavinDatabase();
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await client.query(`INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'main', 'اصلی')`, [
      TENANT,
    ]);
    await client.query(
      `INSERT INTO orgs.user_profile (id, tenant_id, keycloak_sub, username, display_name, source)
       VALUES ($1, $2, 'kc-user', 'user', 'کاربر', 'local')`,
      [USER, TENANT],
    );
    await client.query(
      `INSERT INTO auth.permission (key, module, description) VALUES ($1, 'crm', $1)`,
      [PERMISSION],
    );
    const role = await client.query<{ id: string }>(
      `INSERT INTO auth.role (tenant_id, key, name_fa) VALUES ($1, 'probe', 'آزمون') RETURNING id`,
      [TENANT],
    );
    roleId = role.rows[0]?.id ?? '';
    await client.query(
      `INSERT INTO auth.role_permission (role_id, permission_key, default_scope)
       VALUES ($1, $2, 'tenant')`,
      [roleId, PERMISSION],
    );
  });
  appPool = new pg.Pool(database.app);
}

async function grant(): Promise<void> {
  await appPool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     VALUES ($1, 'user', $2, $3, 'tenant')`,
    [TENANT, USER, roleId],
  );
}

async function revoke(): Promise<void> {
  await appPool.query('DELETE FROM auth.role_binding WHERE tenant_id = $1', [TENANT]);
}

/** What an RBAC change does: the change and an `authz.changed` event, then the relay publishes. */
async function publishAuthzChanged(): Promise<void> {
  const event = createEvent({
    event_type: AUTHZ_CHANGED_EVENT,
    schema_version: 1,
    tenant_id: TENANT,
    aggregate_type: 'role_binding',
    aggregate_id: randomUUID(),
    aggregate_version: 1,
    correlation_id: randomUUID(),
    actor: { type: 'system', id: 'integration-test' },
    payload: {},
  });
  await writeOutbox(appPool, event);
  const client = await appPool.connect();
  try {
    await relayBatch(client, jetStreamPublisher(bus.js));
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  await Promise.all([prepareDatabase(), startValkey(), startNats()]);
}, 240_000);

afterAll(async () => {
  valkey?.disconnect();
  await bus?.connection.drain();
  await appPool?.end();
  await Promise.all([database?.container.stop(), valkeyContainer?.stop(), natsContainer?.stop()]);
}, 60_000);

describe('authorizer cache', () => {
  beforeEach(async () => {
    await valkey.flushall();
  });

  it('serves cached access for 30 s and drops it on authz.changed (AT-17 < 60 s)', async () => {
    const authorizer = createAuthorizer({ db: appPool, cache: valkey });
    const consumer = await consume({
      bus,
      pool: appPool,
      consumer: 'authz-cache-test',
      eventTypes: [AUTHZ_CHANGED_EVENT],
      handler: onAuthzChanged(authorizer),
    });
    try {
      expect(hasPermission(await authorizer.access(principal), PERMISSION)).toBe(false);
      await grant();
      // Still the cached decision: the change has not been announced yet.
      expect(hasPermission(await authorizer.access(principal), PERMISSION)).toBe(false);
      const announced = Date.now();
      await publishAuthzChanged();
      await vi.waitFor(
        async () =>
          expect(hasPermission(await authorizer.access(principal), PERMISSION)).toBe(true),
        { timeout: 10_000, interval: 50 },
      );
      expect(Date.now() - announced).toBeLessThan(60_000);
    } finally {
      await consumer.stop();
      await revoke();
    }
  });

  it('entries expire after the TTL even without an event', async () => {
    const authorizer = createAuthorizer({ db: appPool, cache: valkey, ttlSeconds: 1 });
    expect(hasPermission(await authorizer.access(principal), PERMISSION)).toBe(false);
    await grant();
    await vi.waitFor(
      async () => expect(hasPermission(await authorizer.access(principal), PERMISSION)).toBe(true),
      { timeout: 5_000, interval: 100 },
    );
    await revoke();
  });

  it('keeps deciding from Postgres when Valkey is unreachable', async () => {
    const offline = new Redis({
      port: await freePort(),
      lazyConnect: true,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });
    const errors: unknown[] = [];
    const authorizer = createAuthorizer({
      db: appPool,
      cache: offline,
      onCacheError: (error) => errors.push(error),
    });
    await grant();
    try {
      expect(hasPermission(await authorizer.access(principal), PERMISSION)).toBe(true);
      expect(errors.length).toBeGreaterThan(0);
    } finally {
      await revoke();
      offline.disconnect();
    }
  });
});
