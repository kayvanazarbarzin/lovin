// @integration — ADR-001 PoC gate (T-020) against Corteza 2024.9.10. Record count comes from
// CORTEZA_POC_RECORDS (default 2 000 for CI; the gate run uses 100 000). Measures the five gate
// criteria through the adapter: latency, custom field without code change, team scope, change →
// projection latency and no loss across a projector restart.
import { randomUUID } from 'node:crypto';
import type { Access } from '@lavin/authz';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { serviceAccount, startCorteza, type CortezaStack } from './corteza-stack.ts';
import {
  advisoryLock,
  cortezaCrm,
  reconcileEntity,
  startProjector,
  type CortezaClient,
  type CrmRepository,
} from './index.ts';

disableRyukOnWindows();
const RECORDS = Number(process.env['CORTEZA_POC_RECORDS'] ?? 2_000);
const tenant = randomUUID();
const teams = Array.from({ length: 10 }, () => randomUUID());
const [teamA, teamB] = teams as [string, string];
const grants = (scope: Access['grants'][string]): Access['grants'] =>
  Object.fromEntries(['view', 'create', 'edit'].map((action) => [`crm.lead.${action}`, scope]));
const admin: Access = {
  tenantId: tenant,
  userId: randomUUID(),
  teamIds: [],
  grants: grants([[]]),
  redactions: {},
};
const agentA: Access = {
  ...admin,
  userId: randomUUID(),
  teamIds: [teamA],
  grants: grants([[{ scope: 'team', ids: [teamA] }]]),
};
const results: Record<string, unknown> = { records: RECORDS };
let stack: CortezaStack;
let database: LavinDatabase;
let pool: pg.Pool;
let client: CortezaClient;
let cortezaAdmin: CortezaClient;
let crm: CrmRepository;
const ids: { a: string[]; b: string[] } = { a: [], b: [] };
const target = () => ({ client, crm, pool, tenantId: tenant });

async function timed<T>(samples: number, run: (index: number) => Promise<T>) {
  const times: number[] = [];
  for (let index = 0; index < samples; index++) {
    const started = performance.now();
    await run(index);
    times.push(performance.now() - started);
  }
  times.sort((x, y) => x - y);
  const at = (q: number) =>
    Math.round(times[Math.min(times.length - 1, Math.floor(times.length * q))] ?? 0);
  return { p50: at(0.5), p95: at(0.95) };
}

/** Loads RECORDS leads through the adapter with 32 parallel writers, spread over 10 teams. */
async function load() {
  const started = performance.now();
  let next = 0;
  const worker = async () => {
    for (let index = next++; index < RECORDS; index = next++) {
      const team = teams[index % teams.length] ?? teamA;
      const fields = {
        title: `شرکت نمونه ${index} Co`,
        phone: `0912${String(index).padStart(7, '0')}`,
        status: 'new',
        score: index % 100,
      };
      const record = await crm.create(admin, 'lead', fields, {
        teamId: team,
        ownerUserId: admin.userId ?? '',
      });
      if (record && team === teamA && ids.a.length < 200) ids.a.push(record.id);
      if (record && team === teamB && ids.b.length < 200) ids.b.push(record.id);
    }
  };
  await Promise.all(Array.from({ length: 32 }, worker));
  results['loadPerSecond'] = Math.round(RECORDS / ((performance.now() - started) / 1000));
}

beforeAll(async () => {
  [stack, database] = await Promise.all([startCorteza(), startLavinDatabase()]);
  await withClient(database.migrator, (db) => migrate(db, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 8 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'crm', 'CRM')", [tenant]);
  ({ admin: cortezaAdmin, client } = await serviceAccount(stack));
  crm = cortezaCrm(client, {
    namespace: 'lavin_crm',
    moduleTtlMs: 1_000,
    lock: advisoryLock(pool),
  });
  await load();
}, 1_800_000);

afterAll(async () => {
  console.info('CORTEZA_POC ' + JSON.stringify(results));
  await pool?.end();
  await Promise.all([stack?.stop(), database?.container.stop()]);
}, 120_000);

describe(`Corteza gate on ${RECORDS} leads`, () => {
  it('gate 1: CRUD + search through the adapter, p95 < 300 ms', async () => {
    const pick = (index: number) => ids.a[index % ids.a.length] ?? '';
    results['get'] = await timed(50, (i) => crm.get(agentA, 'lead', pick(i)));
    results['searchText'] = await timed(50, (i) =>
      crm.search(admin, 'lead', { text: `نمونه ${(i * 37) % RECORDS} `, limit: 20 }),
    );
    results['searchTeam'] = await timed(50, () => crm.search(agentA, 'lead', { limit: 20 }));
    results['create'] = await timed(50, (i) =>
      crm.create(
        admin,
        'lead',
        { title: `bench ${i}` },
        { teamId: teamA, ownerUserId: admin.userId ?? '' },
      ),
    );
    const revisions = await Promise.all(
      Array.from({ length: 50 }, async (_, i) => (await crm.get(admin, 'lead', pick(i)))?.revision),
    );
    results['update'] = await timed(50, (i) =>
      crm.update(admin, 'lead', pick(i), { fields: { score: i }, revision: revisions[i] ?? 0 }),
    );
    for (const key of ['get', 'searchText', 'searchTeam', 'create', 'update']) {
      expect((results[key] as { p95: number }).p95).toBeLessThan(300);
    }
  });

  it('gate 2: a field added in Corteza appears in adapter output without code change', async () => {
    const { ns, module } = await crm.meta('lead');
    await cortezaAdmin.request('POST', `/compose/namespace/${ns}/module/${module.moduleID}`, {
      name: module.name,
      handle: module.handle,
      fields: [...module.fields, { name: 'utm_campaign', kind: 'String', label: 'UTM campaign' }],
    });
    await vi.waitFor(
      async () => {
        const record = await crm.create(
          admin,
          'lead',
          { title: 'نوروز', utm_campaign: 'nowruz-1405' },
          { teamId: teamA, ownerUserId: admin.userId ?? '' },
        );
        expect((await crm.get(admin, 'lead', record?.id ?? ''))?.fields['utm_campaign']).toBe(
          'nowruz-1405',
        );
      },
      { timeout: 10_000, interval: 500 },
    );
    expect((await crm.get(admin, 'lead', ids.a[0] ?? ''))?.fields).toHaveProperty(
      'utm_campaign',
      null,
    );
  });

  it('gate 3 (AT-01): a team A agent cannot see team B leads; same answer as a missing lead', async () => {
    expect(await crm.get(agentA, 'lead', ids.a[0] ?? '')).not.toBeNull();
    expect(await crm.get(agentA, 'lead', ids.b[0] ?? '')).toBeNull();
    expect(await crm.get(agentA, 'lead', '999999999999999999')).toBeNull();
    expect(
      await crm.update(agentA, 'lead', ids.b[0] ?? '', { fields: { score: 1 }, revision: 1 }),
    ).toBeNull();
    const visible = await crm.search(agentA, 'lead', { limit: 100 });
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.every((record) => record.teamId === teamA)).toBe(true);
  });

  it('gate 4: change → projection < 2 s, nothing lost across a projector restart', async () => {
    const projection = async (id: string) =>
      (
        await pool.query<{ revision: number; deleted: boolean }>(
          'SELECT revision, deleted FROM sale.crm_record WHERE tenant_id = $1 AND record_id = $2',
          [tenant, id],
        )
      ).rows[0];
    const catchUp = performance.now();
    let projector = startProjector({ ...target(), entities: ['lead'], intervalMs: 250 });
    await vi.waitFor(
      async () =>
        expect((await pool.query('SELECT 1 FROM sale.crm_record')).rowCount).toBeGreaterThanOrEqual(
          RECORDS,
        ),
      { timeout: 1_200_000, interval: 1_000 },
    );
    results['initialProjectionSeconds'] = Math.round((performance.now() - catchUp) / 1000);
    expect(results['initialProjectionSeconds']).toBeLessThan(120); // T-103 (batched pages)
    const lags: number[] = [];
    for (let i = 0; i < 10; i++) {
      const started = performance.now();
      const record = await crm.create(
        admin,
        'lead',
        { title: `lag ${i}` },
        { teamId: teamA, ownerUserId: admin.userId ?? '' },
      );
      await vi.waitFor(async () => expect(await projection(record?.id ?? '')).toBeDefined(), {
        timeout: 5_000,
        interval: 50,
      });
      lags.push(performance.now() - started);
    }
    results['projectionLagMaxMs'] = Math.round(Math.max(...lags));
    expect(Math.max(...lags)).toBeLessThan(2_000);
    await projector.stop();
    const created = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        crm.create(
          admin,
          'lead',
          { title: `offline ${i}` },
          { teamId: teamB, ownerUserId: admin.userId ?? '' },
        ),
      ),
    );
    const updated = await Promise.all(
      ids.a.slice(0, 5).map(async (id) => {
        const revision = (await crm.get(admin, 'lead', id))?.revision ?? 0;
        return crm.update(admin, 'lead', id, { fields: { score: 99 }, revision });
      }),
    );
    const { ns, module } = await crm.meta('lead');
    await client.deleteRecord(ns, module.moduleID, ids.b[1] ?? '');
    projector = startProjector({ ...target(), entities: ['lead'], intervalMs: 250 });
    await vi.waitFor(
      async () => {
        for (const record of created) expect(await projection(record?.id ?? '')).toBeDefined();
        for (const record of updated)
          expect((await projection(record?.id ?? ''))?.revision).toBe(record?.revision);
        expect((await projection(ids.b[1] ?? ''))?.deleted).toBe(true);
      },
      { timeout: 30_000, interval: 250 },
    );
    await projector.stop();
  });

  it('T-102: reconciliation repairs a forced projection gap in one run', async () => {
    const live = () =>
      pool.query<{ record_id: string }>(
        "SELECT record_id FROM sale.crm_record WHERE tenant_id = $1 AND entity = 'lead' AND NOT deleted ORDER BY record_id",
        [tenant],
      );
    const before = (await live()).rows.map((row) => row.record_id);
    expect(await reconcileEntity(target(), 'lead')).toMatchObject({ resynced: false });
    const lost = await pool.query(
      `DELETE FROM sale.crm_record WHERE tenant_id = $1 AND (entity, record_id) IN
         (SELECT entity, record_id FROM sale.crm_record WHERE tenant_id = $1 AND NOT deleted LIMIT 50)`,
      [tenant],
    );
    expect(lost.rowCount).toBe(50);
    const run = await reconcileEntity(target(), 'lead');
    expect(run).toMatchObject({ resynced: true, projected: before.length - 50 });
    expect(run.corteza).toBe(before.length);
    expect((await live()).rows.map((row) => row.record_id)).toEqual(before);
    expect(await reconcileEntity(target(), 'lead')).toMatchObject({ resynced: false });
  });
});
