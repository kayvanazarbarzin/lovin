// @integration — T-629 the role of the worker's service account on a migrated database with the real
// permission matrix: `pnpm org:install` leaves `lavin-worker` with the three lead permissions of
// BPM-LEAD-01 at tenant scope, also where someone had bound it to an administrator's role before.
// The process itself runs with this role in apps/worker (p0-processes.integration.test.ts).
import { randomUUID } from 'node:crypto';
import { loadAccess, type AuthzPrincipal } from '@lavin/authz';
import { disableRyukOnWindows } from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { transaction } from './db.ts';
import { grantWorker, WORKER_CLIENT } from './modules/iam/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenants = { a: randomUUID(), b: randomUUID() };
let pool: pg.Pool;
let stopDatabase: () => Promise<unknown>;

const worker = (tenantId: string): AuthzPrincipal => ({
  kind: 'service',
  tenantId,
  subject: 'service-account-lavin-worker',
  clientId: WORKER_CLIENT,
  groups: [],
});

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  pool = started.pool;
  stopDatabase = () => started.database.container.stop();
  for (const [slug, id] of Object.entries(tenants))
    await pool.query('INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, $2)', [
      id,
      `tenant-${slug}`,
    ]);
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     SELECT $1, 'service', $2, id, 'tenant' FROM auth.role
      WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [tenants.a, WORKER_CLIENT],
  );
}, 300_000);

afterAll(async () => {
  await pool?.end();
  await stopDatabase?.();
});

it('holds the three lead permissions and nothing else, however often the install runs', async () => {
  for (let run = 0; run < 2; run += 1) {
    await transaction(pool, (tx) => grantWorker(tx, tenants.a));
    const access = await loadAccess(pool, worker(tenants.a));
    expect(access.grants).toEqual({
      'crm.lead.assign': [[]],
      'crm.lead.edit': [[]],
      'crm.lead.view': [[]],
    });
  }
  const { rows } = await pool.query(
    `SELECT r.key FROM auth.role_binding b JOIN auth.role r ON r.id = b.role_id
      WHERE b.principal_type = 'service' AND b.principal_id = $1`,
    [WORKER_CLIENT],
  );
  expect(rows).toEqual([{ key: 'service.worker' }]);
});

it('gives nothing in another tenant', async () => {
  expect((await loadAccess(pool, worker(tenants.b))).grants).toEqual({});
});
