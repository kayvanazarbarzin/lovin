// @integration — T-103 on Corteza 2024.9.10 (docs/poc/corteza.md conditions 1, 2 and 4): the
// adapter runs on its least-privilege service account (client-credentials token), updates are
// guarded by revision (one of two concurrent updates gets 412), and the batched projector writes
// exactly one `crm.lead.changed.v1` per change in the projection transaction.
import { randomUUID } from 'node:crypto';
import type { Access } from '@lavin/authz';
import { PLUGIN_EVENTS } from '@lavin/contracts';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { serviceAccount, startCorteza, type CortezaStack } from './corteza-stack.ts';
import {
  advisoryLock,
  CrmConflictError,
  cortezaCrm,
  ensureCrmSchema,
  recordAggregateId,
  syncEntity,
  type CortezaClient,
  type CrmRepository,
} from './index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const team = randomUUID();
const access: Access = {
  tenantId: tenant,
  userId: randomUUID(),
  teamIds: [],
  grants: Object.fromEntries(['view', 'create', 'edit'].map((a) => [`crm.lead.${a}`, [[]]])),
  redactions: {},
};
const owner = { teamId: team, ownerUserId: access.userId ?? '' };
let stack: CortezaStack;
let database: LavinDatabase;
let pool: pg.Pool;
let admin: CortezaClient;
let client: CortezaClient;
let crm: CrmRepository;

beforeAll(async () => {
  [stack, database] = await Promise.all([startCorteza(), startLavinDatabase()]);
  await withClient(database.migrator, (db) => migrate(db, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 6 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'crm', 'CRM')", [tenant]);
  ({ admin, client } = await serviceAccount(stack));
  crm = cortezaCrm(client, { namespace: 'lavin_crm', lock: advisoryLock(pool) });
}, 900_000);

/** T-546: the projector's events fit the published plugin catalogue, as the bus carries them. */
async function expectCatalogueEvents(tenantId: string) {
  const { rows } = await pool.query<{ event_id: string; occurred_at: Date }>(
    `SELECT id AS event_id, event_type, tenant_id, aggregate_type, aggregate_id,
            aggregate_version::int, occurred_at, payload
       FROM evnt.outbox WHERE tenant_id = $1 AND event_type = 'crm.lead.changed.v1'`,
    [tenantId],
  );
  const schema = PLUGIN_EVENTS['crm.lead.changed.v1'].schema;
  const refused = rows.filter(
    (row) => !schema.safeParse({ ...row, occurred_at: row.occurred_at.toISOString() }).success,
  );
  expect(rows.length).toBeGreaterThan(0);
  expect(refused.map((row) => row.event_id)).toEqual([]);
}

afterAll(async () => {
  await pool?.end();
  await Promise.all([stack?.stop(), database?.container.stop()]);
}, 120_000);

const lead = async (title: string) => {
  const record = await crm.create(access, 'lead', { title }, owner);
  if (!record) throw new Error('create refused');
  return record;
};

describe('T-103: Corteza adapter hardening', () => {
  it.each(['quote', 'contract'] as const)(
    'stores %s metadata only in its CRM scope',
    async (entity) => {
      const scoped = (teamId: string): Access => ({
        ...access,
        grants: Object.fromEntries(
          ['create', 'view'].map((action) => [
            `crm.${entity}.${action}`,
            [[{ scope: 'team', ids: [teamId] }]],
          ]),
        ),
      });
      const fields = {
        title: 'سند فروش',
        deal_id: randomUUID(),
        contact_id: randomUUID(),
        template_key: entity,
      };
      const other = scoped(randomUUID());
      expect(await crm.create(other, entity, fields, owner)).toBeNull();
      const record = await crm.create(scoped(team), entity, fields, owner);
      if (!record) throw new Error('Document metadata was refused');
      expect((await crm.get(scoped(team), entity, record.id))?.fields).toMatchObject(fields);
      expect(await crm.get(other, entity, record.id)).toBeNull();
    },
  );

  it('the service account sees only lavin_crm; Corteza refuses another namespace', async () => {
    const other = await ensureCrmSchema(admin, 'other_crm');
    const otherModule = (await admin.modules(other)).set[0];
    expect((await client.namespaces('lavin_crm')).set).toHaveLength(1);
    expect((await client.namespaces('other_crm')).set).toHaveLength(0);
    await expect(client.request('GET', `/compose/namespace/${other}`)).rejects.toThrow(
      /not allowed/,
    );
    await expect(client.search(other, otherModule?.moduleID ?? '', {})).rejects.toThrow(
      /not allowed/,
    );
  });

  it('two concurrent updates with the same revision: one succeeds, one gets 412', async () => {
    const record = await lead('هم‌زمان');
    const settled = await Promise.allSettled(
      [1, 2].map((score) =>
        crm.update(access, 'lead', record.id, { fields: { score }, revision: record.revision }),
      ),
    );
    const fulfilled = settled.filter((result) => result.status === 'fulfilled');
    const refused = settled.filter((result) => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect((refused[0] as PromiseRejectedResult).reason).toBeInstanceOf(CrmConflictError);
    const stale = crm.update(access, 'lead', record.id, {
      fields: { score: 3 },
      revision: record.revision,
    });
    await expect(stale).rejects.toBeInstanceOf(CrmConflictError);
    const current = await crm.get(access, 'lead', record.id);
    const next = await crm.update(access, 'lead', record.id, {
      fields: { score: 4 },
      revision: current?.revision ?? 0,
    });
    expect(next?.fields['score']).toBe(4);
  });

  it('each projected change emits exactly one crm.lead.changed.v1', async () => {
    const target = { client, crm, pool, tenantId: tenant };
    const records = await Promise.all(Array.from({ length: 30 }, (_, i) => lead(`رویداد ${i}`)));
    await syncEntity(target, 'lead');
    for (const record of records.slice(0, 10))
      await crm.update(access, 'lead', record.id, {
        fields: { score: 7 },
        revision: record.revision,
      });
    const { ns, module } = await crm.meta('lead');
    for (const record of records.slice(10, 15))
      await client.deleteRecord(ns, module.moduleID, record.id);
    await syncEntity(target, 'lead');
    await syncEntity(target, 'lead', true); // a full re-read changes nothing → no event
    const { rows } = await pool.query<{ record_id: string; changes: string[]; aggregate: string }>(
      `SELECT payload->>'record_id' AS record_id, array_agg(payload->>'change' ORDER BY occurred_at) AS changes,
              min(aggregate_id::text) AS aggregate
         FROM evnt.outbox WHERE tenant_id = $1 AND event_type = 'crm.lead.changed.v1'
          AND payload->>'record_id' = ANY($2) GROUP BY 1`,
      [tenant, records.map((record) => record.id)],
    );
    const byRecord = new Map(rows.map((row) => [row.record_id, row]));
    await expectCatalogueEvents(tenant); // T-546
    records.forEach((record, index) => {
      const expected =
        index < 10 ? ['created', 'updated'] : index < 15 ? ['created', 'deleted'] : ['created'];
      expect(byRecord.get(record.id)?.changes).toEqual(expected);
      expect(byRecord.get(record.id)?.aggregate).toBe(recordAggregateId(tenant, 'lead', record.id));
    });
    // T-328: the projection keeps Corteza's creation time (analytics day of a lead)
    const created = await pool.query<{ id: string; created_at: Date }>(
      `SELECT record_id AS id, created_at FROM sale.crm_record
        WHERE tenant_id = $1 AND entity = 'lead' AND record_id = ANY($2)`,
      [tenant, records.map((record) => record.id)],
    );
    expect(created.rows).toHaveLength(records.length);
    for (const row of created.rows) {
      const record = records.find((item) => item.id === row.id);
      expect(row.created_at.toISOString()).toBe(new Date(record?.createdAt ?? '').toISOString());
    }
  });
});
