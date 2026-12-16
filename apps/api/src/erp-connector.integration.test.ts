// @integration — T-509 ERP connector (Rahkaran, admin-defined) on a migrated DB with the real
// matrix and a stand-in ERP (`startSmsPanel`, a programmable HTTP server) that answers a login with
// a session cookie, customers as paged JSON, products as JSON and invoices as SOAP/XML: only the
// system admin defines it, flag off → 404 and no outbound call, the read sync is idempotent, every
// call writes one audit row, a failed sync keeps the previous data, a record gone from the ERP is
// marked deleted, and the password appears in no response, log line or audit row.
import { randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { loadAccess } from '@lavin/authz';
import { isFeatureEnabled, kekFromBytes } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  startSmsPanel,
  type SmsPanelStandIn,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { erpRoutes, syncErpConnectors } from './modules/sales/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const kek = kekFromBytes(randomBytes(32));
const SECRET = randomBytes(20).toString('hex');
const T0 = Date.parse('2026-12-16T06:00:00Z');
const MINUTE = 60_000;
const tenant = randomUUID();
const other = randomUUID();
const logs: string[] = [];
const bodies: string[] = [];
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let erp: SmsPanelStandIn;
let database: Awaited<ReturnType<typeof startMigratedDatabase>>['database'];
let admin: TestPerson;
let agent: TestPerson;
let stranger: TestPerson;
type Json = Record<string, unknown>;

let customers = [1, 2, 3].map((id) => ({ Id: `C${id}`, Name: `مشتری ${id}` }));
const invoices = `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>
  <GetInvoicesResult><Invoice><Id>INV-1</Id><State>پرداخت‌شده</State><Total>1200000</Total></Invoice>
  </GetInvoicesResult></s:Body></s:Envelope>`;

function program() {
  erp.on('POST /login', { headers: { 'set-cookie': 'sg-auth=s3ss; HttpOnly' } });
  erp.on('GET /customers', (request) => {
    const page = Number(request.query['page']);
    return { json: { items: customers.slice((page - 1) * 2, page * 2) } };
  });
  erp.on('GET /products', { json: [{ Code: 'P1', Title: 'پیچ', Price: 25000 }] });
  erp.on('POST /Sales.svc', { headers: { 'content-type': 'text/xml' }, text: invoices });
}

async function enableFlag(tenantId: string, actor: string) {
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
       activated_at) VALUES ('feature.sales.erp', $1, 'prod', 'true', 1, 'active', $2, now())`,
    [tenantId, actor],
  );
}

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  ({ pool, database } = started);
  const issuer = await createTestIssuer();
  for (const [id, slug] of [
    [tenant, 'erp-a'],
    [other, 'erp-b'],
  ])
    await pool.query('INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, $3)', [
      id,
      slug,
      'راهکاران',
    ]);
  admin = await createPerson(pool, issuer, { tenantId: tenant, role: 'system_admin' });
  agent = await createPerson(pool, issuer, { tenantId: tenant, role: 'sales_agent' });
  stranger = await createPerson(pool, issuer, { tenantId: other, role: 'system_admin' });
  erp = await startSmsPanel();
  program();
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logs.push(chunk.toString('utf8'));
      done();
    },
  });
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    logger: { level: 'debug', stream },
    modules: [erpRoutes({ pool, audit, kek, internalHosts: [erp.host] })],
  });
}, 300_000);

afterAll(async () => {
  await app?.close();
  await erp?.close();
  await pool?.end();
  await database?.container.stop();
});

async function send(who: TestPerson, line: string, body?: unknown) {
  const [method, url] = line.split(' ') as ['GET' | 'POST' | 'PUT', string];
  const reply = await app.inject({
    method,
    url: '/api/v1' + url,
    headers: who.headers,
    ...(body ? { payload: body as Json } : {}),
  });
  bodies.push(reply.body);
  return { status: reply.statusCode, body: reply.json() as Json };
}

const sync = (at: number) =>
  syncErpConnectors({ pool, kek, internalHosts: [erp.host], now: () => new Date(at) });

const definition = () => ({
  auth: {
    mode: 'login',
    request: {
      method: 'POST',
      url: `${erp.url}/login`,
      body: { format: 'json', fields: { username: '{username}', password: '{password}' } },
    },
    session: { from: 'cookie' },
    header: { name: 'Cookie', value: '{session}' },
  },
  customer: {
    request: { method: 'GET', url: `${erp.url}/customers?page={page}&size={page_size}` },
    items: 'items',
    paging: { size: 2 },
    fields: { id: 'Id', name: 'Name' },
  },
  product: {
    request: { method: 'GET', url: `${erp.url}/products` },
    items: '',
    fields: { id: 'Code', name: 'Title', price: 'Price' },
  },
  invoice: {
    request: {
      method: 'POST',
      url: `${erp.url}/Sales.svc`,
      headers: { SOAPAction: 'GetInvoices' },
      body: { format: 'xml', text: '<Envelope><Body><GetInvoices/></Body></Envelope>' },
    },
    answer: 'xml',
    items: 'Envelope.Body.GetInvoicesResult.Invoice',
    fields: { id: 'Id', status: 'State', total: 'Total' },
  },
});
const put = () => ({
  enabled: true,
  definition: definition(),
  secrets: { username: 'lavin', password: SECRET },
});

const records = async () =>
  (
    await pool.query(
      `SELECT entity, external_id, fields, deleted, synced_at FROM sale.erp_record
        WHERE tenant_id = $1 ORDER BY entity, external_id`,
      [tenant],
    )
  ).rows as Json[];
const state = async () =>
  (await pool.query('SELECT * FROM sale.erp_connector WHERE tenant_id = $1', [tenant]))
    .rows[0] as Json;
const audits = async (action: string) =>
  (
    await pool.query(
      `SELECT actor_type, actor_id, outcome, changes, correlation_id FROM logs.audit_event
        WHERE action = $1 ORDER BY occurred_at, id`,
      [action],
    )
  ).rows as Json[];

describe('T-509 ERP connector', () => {
  it('answers 404 while the flag is off and is for the system admin only', async () => {
    expect((await send(admin, 'GET /sales/erp-connector')).body['code']).toBe('FEATURE_DISABLED');
    await enableFlag(tenant, admin.id);
    await enableFlag(other, stranger.id);
    expect((await send(agent, 'PUT /sales/erp-connector', put())).status).toBe(403);
    expect((await send(agent, 'POST /sales/erp-connector/test')).status).toBe(403);
    const missing = { ...put(), secrets: { username: 'lavin' } };
    const invalid = await send(admin, 'PUT /sales/erp-connector', missing);
    expect([invalid.status, invalid.body['code']]).toEqual([422, 'INVALID_DEFINITION']);
    const saved = await send(admin, 'PUT /sales/erp-connector', { ...put(), enabled: false });
    expect(saved.status).toBe(200);
    expect((saved.body['definition'] as Json)['secrets_set']).toEqual(['username', 'password']);
    expect((await send(stranger, 'GET /sales/erp-connector')).body['connector']).toBeNull();
  });

  it('makes no outbound call while the connector is off or the flag is off', async () => {
    erp.requests.length = 0;
    expect(await sync(T0)).toBe(0);
    await send(admin, 'PUT /sales/erp-connector', { ...put(), secrets: {} });
    await pool.query(
      "UPDATE conf.value SET value = 'false' WHERE key = 'feature.sales.erp' AND tenant_id = $1",
      [tenant],
    );
    expect(await sync(T0)).toBe(0);
    expect(erp.requests).toEqual([]);
    await pool.query(
      "UPDATE conf.value SET value = 'true' WHERE key = 'feature.sales.erp' AND tenant_id = $1",
      [tenant],
    );
  });

  it('tests the first pages, saving nothing, one audit row per call', async () => {
    erp.requests.length = 0;
    const tested = await send(admin, 'POST /sales/erp-connector/test');
    expect(tested.body).toEqual({ ok: true, items: { customer: 2, product: 1, invoice: 1 } });
    expect(erp.requests.map((request) => request.path)).toEqual([
      '/login',
      '/customers',
      '/products',
      '/Sales.svc',
    ]);
    expect(await records()).toEqual([]);
    const calls = await audits('sales.erp.call');
    expect(calls.map((row) => [row['actor_type'], row['actor_id'], row['outcome']])).toEqual(
      Array(4).fill(['user', admin.id, 'success']),
    );
  });

  it('syncs every page idempotently, one audit row per call, as the worker service', async () => {
    erp.requests.length = 0;
    expect(await sync(T0)).toBe(1);
    expect(erp.requests.length).toBe(5); // login, two customer pages, products, invoices
    expect(
      erp.requests
        .filter((r) => r.path !== '/login')
        .every((r) => r.headers.cookie === 'sg-auth=s3ss'),
    ).toBe(true);
    const first = await records();
    expect(first.map((row) => `${row['entity']}:${row['external_id']}`)).toEqual([
      'customer:C1',
      'customer:C2',
      'customer:C3',
      'invoice:INV-1',
      'product:P1',
    ]);
    expect(first.find((row) => row['external_id'] === 'INV-1')?.['fields']).toEqual({
      status: 'پرداخت‌شده',
      total: '1200000',
    });
    const workerCalls = (await audits('sales.erp.call')).filter(
      (row) => row['actor_type'] === 'service',
    );
    expect(workerCalls.map((row) => row['actor_id'])).toEqual(Array(5).fill('erp-sync'));
    expect(new Set(workerCalls.map((row) => row['correlation_id'])).size).toBe(1);
    expect(await sync(T0 + MINUTE)).toBe(0); // not due before interval_minutes
    expect(await sync(T0 + 16 * MINUTE)).toBe(1);
    expect(await records()).toEqual(first);
    expect((await audits('sales.erp.sync')).length).toBe(1);
    expect(await state()).toMatchObject({ health: 'up', failures: 0 });
  });

  it('keeps the previous data when a sync fails, and marks records gone from the ERP', async () => {
    const before = await records();
    erp.on('POST /Sales.svc', { status: 500, text: 'boom' });
    expect(await sync(T0 + 32 * MINUTE)).toBe(1);
    expect(await records()).toEqual(before);
    expect(await state()).toMatchObject({
      health: 'down',
      health_detail: 'invoice failed: 500',
      failures: 1,
    });
    const failed = (await audits('sales.erp.call')).at(-1);
    expect(failed).toMatchObject({
      outcome: 'error',
      changes: { step: 'invoice', page: 1, items: 0, failure: 'http_500' },
    });
    program();
    customers = customers.slice(0, 2);
    expect(await sync(T0 + 32 * MINUTE)).toBe(0); // backing off
    expect(await sync(T0 + 38 * MINUTE)).toBe(1);
    const after = await records();
    expect(after.find((row) => row['external_id'] === 'C3')?.['deleted']).toBe(true);
    expect(after.filter((row) => !row['deleted']).length).toBe(4);
    const view = await send(admin, 'GET /sales/erp-connector');
    expect(view.body['records']).toEqual({ customer: 2, product: 1, invoice: 1 });
  });

  it('never shows the password in a response, log line or audit row', async () => {
    const rows = await pool.query(
      "SELECT changes::text FROM logs.audit_event WHERE action LIKE 'sales.erp%'",
    );
    const everything = [...bodies, ...logs, ...rows.rows.map((row) => String(row['changes']))].join(
      '\n',
    );
    expect(everything).not.toContain(SECRET);
    expect(erp.requests.some((request) => request.body.includes(SECRET))).toBe(true);
  });
});
