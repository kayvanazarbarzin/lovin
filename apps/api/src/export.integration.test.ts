// @integration — T-331 CSV exports on a migrated DB with the real matrix and real object storage
// (SeaweedFS). Seed = the T-330 dashboard tenant (test-support/dashboard.ts) plus a support
// supervisor of team A1, who may view the dashboard but not export. The worker job is run here
// as the worker runs it. Checks: no `analytics.data.export` → 403; the analyst's lead export
// (no `crm.lead.export`) has its name/phone/e-mail/company columns masked; the manager's has them;
// the file is UTF-8 with BOM and Jalali dates; the audit row carries the filter and the row
// count; another person's export is 404; an expired export answers 410 and its file is removed;
// a 50k-row export is queued at once (202) and built by the job.
import { loadAccess } from '@lavin/authz';
import { objectStore, type ObjectStore } from '@lavin/files';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  startSeaweed,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { analyticsRoutes, exportPendingReports } from './modules/analytics/index.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { refreshSalesAnalytics } from './modules/crm/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';
import { ids, people, seedDashboard, tenant } from './test-support/dashboard.ts';

disableRyukOnWindows();
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let store: ObjectStore;
let supervisor: TestPerson;
let close: () => Promise<void>;
type Json = Record<string, unknown>;
const PERIOD = { from: '2027-01-01T00:00:00Z', to: '2027-02-01T00:00:00Z' };

beforeAll(async () => {
  const [started, seaweed] = await Promise.all([startMigratedDatabase(6), startSeaweed()]);
  pool = started.pool;
  store = objectStore({ ...seaweed, bucket: 'lavin-exports' });
  await store.ensureBucket();
  const issuer = await createTestIssuer();
  await seedDashboard(pool, issuer);
  await refreshSalesAnalytics(pool);
  supervisor = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'support_supervisor',
    teams: [ids.teamA1],
    businessUnitId: ids.unitA,
  });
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
    modules: [analyticsRoutes({ pool, audit, files: { store } })],
  });
  close = async () => {
    await app.close();
    await pool.end();
    await Promise.all([started.database.container.stop(), seaweed.stop()]);
  };
}, 300_000);

afterAll(async () => {
  await close?.();
});

async function call(who: TestPerson, method: 'GET' | 'POST', url: string, body?: Json) {
  const reply = await app.inject({
    method,
    url: '/api/v1' + url,
    headers: who.headers,
    ...(body ? { payload: body } : {}),
  });
  return { status: reply.statusCode, body: reply.json() as Json };
}

const request = (who: TestPerson, body: Json) =>
  call(who, 'POST', '/reports/dashboard/exports', { ...PERIOD, ...body });

const runJobs = async () => {
  while (await exportPendingReports({ pool, tenantId: tenant, store }));
};

/** Requests an export, runs the job and downloads the file through the signed link. */
async function exported(who: TestPerson, body: Json) {
  const queued = await request(who, body);
  expect(queued.status).toBe(202);
  await runJobs();
  const id = String(queued.body['id']);
  const state = await call(who, 'GET', `/reports/dashboard/exports/${id}`);
  const link = await call(who, 'POST', `/reports/dashboard/exports/${id}/url`);
  expect(link.status).toBe(200);
  const file = await fetch(String(link.body['url']));
  const csv = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await file.arrayBuffer());
  return { id, state: state.body, csv, lines: csv.trimEnd().split('\r\n') };
}

describe('who may export', () => {
  it('a role without analytics.data.export gets 403 (even with dashboard view)', async () => {
    expect((await call(supervisor, 'GET', '/reports/dashboard')).status).toBe(200);
    for (const who of [supervisor, people.creatorA, people.agentA1]) {
      expect((await request(who, { report: 'leads' })).status).toBe(403);
    }
  });
});

describe('lead exports and personal data', () => {
  it('the analyst export masks name, phone, e-mail and company', async () => {
    const { state, csv, lines } = await exported(people.analystA, { report: 'leads' });
    expect(state).toMatchObject({ status: 'done', row_count: 3, truncated: false });
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(lines[0]).toContain('تلفن');
    expect(lines).toHaveLength(4);
    const ali = lines.find((line) => line.startsWith('1405/10/15 11:30'));
    expect(ali?.split(',').slice(-4)).toEqual(['***', '***', '***', '***']);
    for (const value of ['+98912', 'ali@example.com', 'علی رضایی', 'شرکت الف']) {
      expect(csv).not.toContain(value);
    }
  });

  it('the team manager export carries them for their own team only', async () => {
    const { state, csv } = await exported(people.managerA1, { report: 'leads' });
    expect(state).toMatchObject({ status: 'done', row_count: 2 });
    expect(csv).toContain('علی رضایی');
    expect(csv).toContain("'+989120000001");
    expect(csv).not.toContain('+989120000003'); // lead 103 is on team A2
  });

  it('the audit row names the filter and the row count; others cannot see the export', async () => {
    const { id } = await exported(people.analystA, { report: 'funnel', channel: 'bale' });
    const { rows } = await pool.query<{ changes: Json; outcome: string }>(
      `SELECT changes, outcome FROM logs.audit_event
        WHERE action = 'analytics.data.export' AND entity_id = $1`,
      [id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.outcome).toBe('success');
    expect(rows[0]?.changes).toMatchObject({
      report: 'funnel',
      row_count: 5,
      filter: { from: '2027-01-01T00:00:00.000Z', channel: 'bale' },
    });
    expect((await call(people.managerA1, 'GET', `/reports/dashboard/exports/${id}`)).status).toBe(
      404,
    );
  });
});

describe('deal exports and money', () => {
  it('amounts outside the financial scope are masked', async () => {
    const analyst = await exported(people.analystA, { report: 'deals', outcome: 'won' });
    expect(analyst.lines.slice(1).map((line) => line.split(',')[5])).toEqual(['***', '***']);
    const manager = await exported(people.managerA1, { report: 'deals', outcome: 'won' });
    expect(manager.lines.slice(1).map((line) => line.split(',')[5])).toEqual(['5000000']);
  });
});

describe('the link expires', () => {
  it('after expires_at the link is refused and the job removes the file', async () => {
    const { id } = await exported(people.analystA, { report: 'sources' });
    const { rows } = await pool.query<{ object_key: string }>(
      `UPDATE sale.report_export SET expires_at = now() - interval '1 minute' WHERE id = $1
       RETURNING object_key`,
      [id],
    );
    const link = await call(people.analystA, 'POST', `/reports/dashboard/exports/${id}/url`);
    expect(link.status).toBe(410);
    expect(link.body['code']).toBe('EXPORT_EXPIRED');
    await runJobs();
    const state = await call(people.analystA, 'GET', `/reports/dashboard/exports/${id}`);
    expect(state.body['status']).toBe('expired');
    await expect(store.get(String(rows[0]?.object_key))).rejects.toThrow();
  });
});

describe('a large export runs as a job', () => {
  it('50,000 leads: the request only queues, the job builds the file', async () => {
    await pool.query(
      `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, owner_user_id,
         fields, created_at, changed_at)
       SELECT $1, 'lead', (9000000000 + g)::text, 1, $2, $3,
              jsonb_build_object('status', 'new', 'source', 'form', 'full_name', 'نام ' || g,
                                 'phone', '+98935' || lpad(g::text, 7, '0')),
              timestamptz '2027-01-20T08:00:00Z' + g * interval '1 second',
              timestamptz '2027-01-20T08:00:00Z' + g * interval '1 second'
         FROM generate_series(1, 50000) AS g`,
      [tenant, ids.teamA1, people.agentA1.id],
    );
    const started = Date.now();
    const queued = await request(people.admin, { report: 'leads' });
    expect(queued.status).toBe(202);
    expect(queued.body['status']).toBe('queued');
    expect(Date.now() - started).toBeLessThan(2_000);
    await runJobs();
    const id = String(queued.body['id']);
    const state = await call(people.admin, 'GET', `/reports/dashboard/exports/${id}`);
    expect(state.body).toMatchObject({ status: 'done', row_count: 50_004, truncated: false });
  }, 120_000);
});
