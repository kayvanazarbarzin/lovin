// @integration: migrated PostgreSQL, app-role writes, signed JWTs, the API guard and real repo.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import { generateKeyPair, SignJWT } from 'jose';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import {
  createAuditStore,
  verifyAudit,
  writeAudit,
  type AuditEntry,
} from './modules/audit/index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const other = randomUUID();
const issuer = 'https://issuer.test/realms/lavin';
const keys = await generateKeyPair('RS256');
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;

function entry(tenantId: string): AuditEntry {
  return {
    tenant_id: tenantId,
    actor_type: 'user',
    actor_id: randomUUID(),
    action: 'iam.role.update',
    entity_type: 'role',
    entity_id: randomUUID(),
    outcome: 'success',
    correlation_id: randomUUID(),
    changes: {
      before: { status: 'active' },
      after: { status: 'disabled', email: 'private@example.invalid' },
    },
  };
}

async function read(tenantId: string, groups: string[], filter = '') {
  const token = await new SignJWT({ typ: 'Bearer', tenant_id: tenantId, groups })
    .setProtectedHeader({ alg: 'RS256' })
    .setSubject(randomUUID())
    .setIssuer(issuer)
    .setAudience('lavin-api')
    .setExpirationTime('5m')
    .setIssuedAt()
    .sign(keys.privateKey);
  return app.inject({
    url: '/api/v1/audit/events' + filter,
    headers: { authorization: 'Bearer ' + token },
  });
}

beforeAll(async () => {
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool(database.app);
  await pool.query(
    "INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'one', 'One'), ($2, 'two', 'Two')",
    [tenant, other],
  );
  await pool.query(
    "INSERT INTO auth.permission (key, module, description) VALUES ('admin.audit.read','admin','Audit')",
  );
  const role = randomUUID();
  await pool.query("INSERT INTO auth.role (id, key, name_fa) VALUES ($1, 'reader', 'ممیز')", [
    role,
  ]);
  await pool.query(
    "INSERT INTO auth.role_permission (role_id, permission_key, default_scope) VALUES ($1, 'admin.audit.read', 'tenant')",
    [role],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     VALUES ($1, 'group', 'readers', $3, 'tenant', NULL), ($2, 'group', 'readers', $3, 'tenant', NULL),
            ($1, 'group', 'team-readers', $3, 'team', $4)`,
    [tenant, other, role, randomUUID()],
  );
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer, audience: 'lavin-api', jwksUrl: issuer },
      async () => keys.publicKey,
    ),
    authorizer: { access: (person) => loadAccess(pool, person) },
    audit: createAuditStore(pool),
    readiness: {},
    issuer,
  });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

describe('audit writer and scoped API', () => {
  it('records 403 with its verified actor, attempted entity, change, time and correlation ID (KPI-08)', async () => {
    const denied = await read(tenant, []);
    expect(denied.statusCode).toBe(403);
    const filter = '?correlation_id=' + denied.json().correlation_id;
    const records = await read(tenant, ['readers'], filter);
    expect(records.statusCode).toBe(200);
    expect(records.json().items).toEqual([
      expect.objectContaining({
        actor_type: 'user',
        actor_id: expect.any(String),
        action: 'admin.audit.read',
        occurred_at: expect.any(String),
        entity_type: 'admin.audit',
        changes: {},
        outcome: 'denied',
        correlation_id: denied.json().correlation_id,
      }),
    ]);
    expect((await read(other, ['readers'], filter)).json().items).toEqual([]);
    expect((await read(tenant, ['team-readers'], filter)).json().items).toEqual([]);
  });

  it('redacts before persistence and returns stable, filtered pages', async () => {
    const change = entry(tenant);
    await Promise.all([
      writeAudit(pool, change),
      writeAudit(pool, change),
      writeAudit(pool, entry(other)),
    ]);
    const query =
      '?actor_id=' +
      change.actor_id +
      '&entity_type=role&entity_id=' +
      change.entity_id +
      '&from=2000-01-01T00:00:00Z&to=2100-01-01T00:00:00Z&limit=1';
    const first = (await read(tenant, ['readers'], query)).json();
    expect(first.items).toHaveLength(1);
    expect(first.items[0].changes.after).toEqual({ status: 'disabled', email: '[REDACTED]' });
    const second = (await read(tenant, ['readers'], query + '&cursor=' + first.next_cursor)).json();
    expect(second.items).toHaveLength(1);
    expect(second.items[0].id).not.toBe(first.items[0].id);
    expect(second.next_cursor).toBeNull();
    expect((await read(tenant, ['readers'], '?cursor=9999999999999999999')).statusCode).toBe(400);
    expect((await read(tenant, ['readers'], '?cursor=abc')).statusCode).toBe(400);
    expect(await verifyAudit(pool)).toBeNull();
  });

  it('rolls the audit row back with its caller, and detects a modified row in the disposable database', async () => {
    const change = entry(tenant);
    await withClient(database.app, async (client) => {
      await client.query('BEGIN');
      await writeAudit(client, change);
      await client.query('ROLLBACK');
    });
    expect(
      (
        await pool.query('SELECT id FROM logs.audit_event WHERE correlation_id=$1', [
          change.correlation_id,
        ])
      ).rowCount,
    ).toBe(0);
    await writeAudit(pool, change);
    await withClient(database.migrator, async (owner) => {
      await owner.query('BEGIN');
      await owner.query('ALTER TABLE logs.audit_event DISABLE TRIGGER audit_event_immutable');
      await owner.query(
        "UPDATE logs.audit_event SET action='test.modified' WHERE correlation_id=$1",
        [change.correlation_id],
      );
      expect(await verifyAudit(owner)).toMatchObject({ tenant_id: tenant });
      await owner.query('ROLLBACK');
    });
    expect(await verifyAudit(pool)).toBeNull();
  });
});
