// @integration — T-320 marketing workspaces, campaigns and touchpoints on a migrated DB with the
// real permission matrix: create/edit with ETag + If-Match (stale = 412); a unit-B marketing
// manager cannot see unit A's campaign (404 + audit); a team viewer reads but cannot edit (403);
// every change writes `marketing.<entity>.<created|updated>.v1` with the row version.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { marketingRoutes } from './modules/marketing/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
const ids = { unitA: '', unitB: '', teamA: '' };
const people: Record<'managerA' | 'managerB' | 'viewerA' | 'creator', TestPerson> = {} as never;

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'mk', 'بازاریابی')", [
    tenant,
  ]);
  const insert = async (sql: string, values: unknown[]) =>
    String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);
  const unitSql = 'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id';
  ids.unitA = await insert(unitSql, [tenant, 'واحد الف']);
  ids.unitB = await insert(unitSql, [tenant, 'واحد ب']);
  ids.teamA = await insert(
    'INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
    [tenant, ids.unitA, 'تیم الف'],
  );
  const unitPerson = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  people.managerA = await unitPerson('marketing_manager', ids.unitA);
  people.managerB = await unitPerson('marketing_manager', ids.unitB);
  people.creator = await unitPerson('content_creator', ids.unitA);
  people.viewerA = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'viewer',
    businessUnitId: ids.unitA,
    teams: [ids.teamA],
  });
}

beforeAll(async () => {
  const started = await startMigratedDatabase(6);
  pool = started.pool;
  const issuer = await createTestIssuer();
  await seed(issuer);
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [marketingRoutes({ pool, audit, webUrl: 'http://localhost:3000' })],
  });
  close = async () => {
    await app.close();
    await pool.end();
    await started.database.container.stop();
  };
}, 300_000);

afterAll(async () => {
  await close?.();
});

const call = (
  who: TestPerson,
  request: { method: 'GET' | 'POST' | 'PATCH'; url: string; payload?: object; ifMatch?: string },
) =>
  app.inject({
    method: request.method,
    url: `/api/v1${request.url}`,
    headers: { ...who.headers, ...(request.ifMatch ? { 'if-match': request.ifMatch } : {}) },
    ...(request.payload ? { payload: request.payload } : {}),
  });

async function events(aggregateId: string) {
  const { rows } = await pool.query<{ event_type: string; aggregate_version: string }>(
    `SELECT event_type, aggregate_version FROM evnt.outbox WHERE aggregate_id = $1
      ORDER BY aggregate_version`,
    [aggregateId],
  );
  return rows.map((row) => `${row.event_type}@${row.aggregate_version}`);
}

const period = { starts_at: '2027-01-01T00:00:00+03:30', ends_at: '2027-03-01T00:00:00+03:30' };

describe('marketing workspaces, campaigns and touchpoints', () => {
  let workspaceId = '';
  let campaignId = '';

  it('creates a workspace in the own unit and refuses another unit with 403', async () => {
    const payload = {
      business_unit_id: ids.unitA,
      name: 'نوروز ۱۴۰۶',
      goal: 'جذب مشتری',
      personas: [{ name: 'خریدار جوان', description: 'زیر ۳۰ سال' }],
      budget: { amount: '1500000000', currency: 'IRR' },
      kpis: [{ key: 'leads', target: 500 }],
      ...period,
    };
    const created = await call(people.managerA, {
      method: 'POST',
      url: '/marketing/workspaces',
      payload,
    });
    expect(created.statusCode).toBe(201);
    expect(created.headers['etag']).toBe('"1"');
    workspaceId = String(created.json()['id']);
    expect(created.json()).toMatchObject({
      owner_id: people.managerA.id,
      budget: { amount: '1500000000.00', currency: 'IRR' },
      starts_at: '2026-12-31T20:30:00.000Z',
    });
    const refused = await call(people.managerA, {
      method: 'POST',
      url: '/marketing/workspaces',
      payload: { ...payload, business_unit_id: ids.unitB },
    });
    expect(refused.statusCode).toBe(403);
    expect(await events(workspaceId)).toEqual(['marketing.workspace.created.v1@1']);
  });

  it('creates a campaign and edits it under If-Match (stale = 412)', async () => {
    const created = await call(people.managerA, {
      method: 'POST',
      url: '/campaigns',
      payload: { workspace_id: workspaceId, name: 'کمپین بله', team_id: ids.teamA, ...period },
    });
    expect(created.statusCode).toBe(201);
    campaignId = String(created.json()['id']);
    expect(created.json()).toMatchObject({ status: 'draft', business_unit_id: ids.unitA });
    const edit = (ifMatch: string, name: string) =>
      call(people.managerA, {
        method: 'PATCH',
        url: `/campaigns/${campaignId}`,
        payload: { name },
        ifMatch,
      });
    const edited = await edit('"1"', 'کمپین بله و روبیکا');
    expect(edited.statusCode).toBe(200);
    expect(edited.headers['etag']).toBe('"2"');
    expect((await edit('"1"', 'کهنه')).statusCode).toBe(412);
    const badPeriod = await call(people.managerA, {
      method: 'PATCH',
      url: `/campaigns/${campaignId}`,
      payload: { ends_at: '2026-01-01T00:00:00Z' },
      ifMatch: '"2"',
    });
    expect(badPeriod.statusCode).toBe(422);
    expect(await events(campaignId)).toEqual([
      'marketing.campaign.created.v1@1',
      'marketing.campaign.updated.v1@2',
    ]);
  });

  it('hides unit A campaigns from the unit B marketing manager (404 + audit)', async () => {
    const hidden = await call(people.managerB, { method: 'GET', url: `/campaigns/${campaignId}` });
    expect(hidden.statusCode).toBe(404);
    const { rows } = await pool.query(
      `SELECT 1 FROM logs.audit_event WHERE action = 'marketing.campaign.view'
          AND outcome = 'denied' AND entity_id = $1 AND actor_id = $2`,
      [campaignId, people.managerB.id],
    );
    expect(rows).toHaveLength(1);
    const list = await call(people.managerB, { method: 'GET', url: '/campaigns' });
    expect(list.json()['items']).toEqual([]);
    const intoA = await call(people.managerB, {
      method: 'POST',
      url: '/campaigns',
      payload: { workspace_id: workspaceId, name: 'نفوذ', ...period },
    });
    expect(intoA.statusCode).toBe(404);
  });

  it('lets a team viewer read the campaign but not edit it (403)', async () => {
    const read = await call(people.viewerA, { method: 'GET', url: `/campaigns/${campaignId}` });
    expect(read.statusCode).toBe(200);
    const edit = await call(people.viewerA, {
      method: 'PATCH',
      url: `/campaigns/${campaignId}`,
      payload: { name: 'x' },
      ifMatch: '"2"',
    });
    expect(edit.statusCode).toBe(403);
    const create = await call(people.creator, {
      method: 'POST',
      url: '/campaigns',
      payload: { workspace_id: workspaceId, name: 'x', ...period },
    });
    expect(create.statusCode).toBe(403);
  });

  it('adds and edits touchpoints only within the campaign edit scope', async () => {
    const url = `/campaigns/${campaignId}/touchpoints`;
    const created = await call(people.managerA, {
      method: 'POST',
      url,
      payload: {
        channel: 'bale',
        scheduled_at: '2027-01-05T09:00:00+03:30',
        utm: { source: 'bale', medium: 'bot', campaign: 'nowruz' },
      },
    });
    expect(created.statusCode).toBe(201);
    const touchpointId = String(created.json()['id']);
    expect(created.json()).toMatchObject({ status: 'planned', utm: { medium: 'bot' } });
    const unknownAccount = await call(people.managerA, {
      method: 'POST',
      url,
      payload: { channel: 'email', channel_account_id: randomUUID() },
    });
    expect(unknownAccount.statusCode).toBe(422);
    const patch = (who: TestPerson, ifMatch: string) =>
      call(who, {
        method: 'PATCH',
        url: `${url}/${touchpointId}`,
        payload: { channel: 'rubika' },
        ifMatch,
      });
    expect((await patch(people.managerA, '"1"')).statusCode).toBe(200);
    expect((await patch(people.managerA, '"1"')).statusCode).toBe(412);
    expect((await patch(people.managerB, '"2"')).statusCode).toBe(404);
    const listed = await call(people.viewerA, { method: 'GET', url });
    expect(listed.json()['items']).toMatchObject([{ id: touchpointId, channel: 'rubika' }]);
    expect((await call(people.managerB, { method: 'GET', url })).statusCode).toBe(404);
    expect(await events(touchpointId)).toEqual([
      'marketing.touchpoint.created.v1@1',
      'marketing.touchpoint.updated.v1@2',
    ]);
  });
});
