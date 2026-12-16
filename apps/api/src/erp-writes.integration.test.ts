// @integration — T-553 on real Corteza and a stand-in ERP: a «send to ERP» request on a won deal
// with product lines waits for an approval (no call before it); the requester may not approve it,
// another team's manager cannot see it; once approved the worker sends it once — a new customer and
// then the proforma, or only the proforma for a customer matched by mobile — with one audit row per
// call, and a sent deal cannot be asked again; a rejected request calls nothing; a failed one is
// never retried and needs a new request; everything is 404 FEATURE_DISABLED while
// `feature.sales.erp_write` is off.
import { randomBytes } from 'node:crypto';
import {
  erpHttpSchema,
  kekFromBytes,
  PIPELINES_KEY,
  storeSecret,
  type Pipeline,
} from '@lavin/settings';
import { createPerson, disableRyukOnWindows, startSmsPanel } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dealLineRoutes, erpWriteRoutes, sendErpWrites } from './modules/sales/index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi((deps) => [dealLineRoutes(deps), erpWriteRoutes(deps)]);
const { call, denied, people, pool, tenant, issuer } = api;
const erp = await startSmsPanel();
const kek = kekFromBytes(randomBytes(32));
const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
afterAll(async () => {
  await erp.close();
  await api.stop();
}, 120_000);

const send = () => sendErpWrites({ pool, kek, internalHosts: [erp.host] });
const pipeline: Pipeline = {
  key: 'b2b',
  name: { fa: 'فروش سازمانی', en: 'Enterprise sales' },
  stages: [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
  ],
  transitions: { new: ['won'] },
};

const definition = () =>
  erpHttpSchema.parse({
    auth: { mode: 'header', header: { name: 'Authorization', value: 'Bearer {api_key}' } },
    product: {
      request: { method: 'GET', url: `${erp.url}/products` },
      items: '',
      fields: { id: 'Id', name: 'Name' },
    },
    write: {
      customer: {
        request: {
          method: 'POST',
          url: `${erp.url}/persons`,
          body: { format: 'json', fields: { Name: '{name}', Mobile: '{phone}' } },
        },
        id: 'Result.Id',
      },
      proforma: {
        request: {
          method: 'POST',
          url: `${erp.url}/proformas`,
          body: {
            format: 'json',
            fields: { Customer: '{customer_id}', Ref: '{reference}', Items: '{lines}' },
          },
        },
        id: 'Result.Id',
        number: 'Result.Number',
        line: { format: 'json', fields: { Product: '{product_id}', Qty: '{quantity:number}' } },
      },
    },
    secrets: { api_key: 'stand-in-key' },
  });

async function setting(key: string, value: string) {
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
       activated_at) VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
    [key, tenant, value, operator.id],
  );
}

async function publishPipeline() {
  const path = '/admin/settings/' + PIPELINES_KEY;
  const body = { value: { pipelines: [pipeline] } };
  const proposed = await call(operator, `PUT ${path}`, body, { 'if-match': '0' });
  const version = Number(proposed.body['version']);
  expect((await call(approver, `POST ${path}/approve`, { version })).status).toBe(200);
}

/** A deal of team A with a contact (unless null), one line and, when `won`, on the won stage. */
async function deal(input: { contact: string | null; won: boolean; lines?: boolean }) {
  const who = people.agentA;
  const body = {
    title: 'تجهیز دفتر',
    pipeline_key: 'b2b',
    ...(input.contact ? { contact_id: input.contact } : {}),
  };
  const created = await call(who, 'POST /deals', body);
  const id = String(created.body['id']);
  if (input.lines !== false)
    await call(
      who,
      `PUT /deals/${id}/lines`,
      { lines: [{ product_id: 'p-1', quantity: 2 }] },
      {
        'if-match': '"0"',
      },
    );
  if (input.won) {
    const version = created.body['version'];
    const moved = await call(who, `POST /deals/${id}/transitions`, {
      target_stage_id: 'won',
      expected_version: version,
    });
    expect(moved.status).toBe(200);
  }
  return id;
}

const ask = (dealId: string, who = people.agentA) => call(who, `POST /deals/${dealId}/erp-writes`);
const decide = (id: string, action: 'approve' | 'reject', who = people.managerA, body?: Json) =>
  call(who, `POST /sales/erp-writes/${id}/${action}`, body);
const calls = async (writeId: string) => {
  const { rows } = await pool.query<{ step: string }>(
    `SELECT changes->>'step' AS step FROM logs.audit_event
      WHERE tenant_id = $1 AND action = 'sales.erp.call' AND entity_id = $2 ORDER BY occurred_at`,
    [tenant, writeId],
  );
  return rows.map((row) => row.step);
};
const contacts = { fresh: '', known: '' };
let wonDeal = '';

beforeAll(async () => {
  await publishPipeline();
  await setting('feature.sales.erp', 'true');
  await pool.query(
    `INSERT INTO sale.erp_record (tenant_id, entity, external_id, fields, synced_at) VALUES
       ($1, 'product', 'p-1', '{"id": "p-1", "name": "کالای یک", "price": "1000", "currency": "IRR"}', now()),
       ($1, 'customer', 'c-1', '{"id": "c-1", "name": "مشتری قدیمی", "phone": "۰۹۱۲۱۱۱۰۰۰۰"}', now())`,
    [tenant],
  );
  await storeSecret(
    pool,
    kek,
    { tenantId: tenant, name: 'sale.erp_connector' },
    JSON.stringify(definition()),
  );
  const fresh = await call(people.agentA, 'POST /contacts', {
    name: 'علی رضایی',
    phone: '09125550000',
  });
  const known = await call(people.agentA, 'POST /contacts', {
    name: 'سارا احمدی',
    phone: '+98 912 111 0000',
  });
  contacts.fresh = String(fresh.body['id']);
  contacts.known = String(known.body['id']);
  wonDeal = await deal({ contact: contacts.fresh, won: true });
}, 300_000);

describe('T-553 ERP writes', () => {
  it('answers 404 FEATURE_DISABLED while the write flag is off', async () => {
    const off = await ask(wonDeal);
    expect(off.status).toBe(404);
    expect(off.body['code']).toBe('FEATURE_DISABLED');
    await setting('feature.sales.erp_write', 'true');
  });

  it('refuses a deal that is not won, has no lines or no contact', async () => {
    const code = async (id: string) => (await ask(id)).body['code'];
    expect(await code(await deal({ contact: contacts.fresh, won: false }))).toBe('DEAL_NOT_WON');
    expect(await code(await deal({ contact: contacts.fresh, won: true, lines: false }))).toBe(
      'NO_LINES',
    );
    expect(await code(await deal({ contact: null, won: true }))).toBe('CONTACT_REQUIRED');
  });

  it('waits for an approval: no call, not by the requester, not seen by another team', async () => {
    const asked = await ask(wonDeal);
    expect(asked.status).toBe(201);
    expect(asked.body).toMatchObject({
      status: 'pending',
      mine: true,
      net_total: 2000,
      contact_name: 'علی رضایی',
    });
    expect((await ask(wonDeal)).body['code']).toBe('WRITE_OPEN');
    erp.requests.length = 0;
    expect(await send()).toBe(0);
    expect(erp.requests).toEqual([]);
    const id = String(asked.body['id']);
    expect((await decide(id, 'approve', people.agentA)).status).toBe(403);
    expect((await decide(id, 'approve', people.managerB)).status).toBe(404);
    expect(await denied(people.managerB, 'sales.erp_write.approve')).toBeGreaterThan(0);
    expect((await call(people.managerB, 'GET /sales/erp-writes')).body['items']).toEqual([]);
    const pending = (await call(people.managerA, 'GET /sales/erp-writes')).body['items'] as Json[];
    expect(pending.map((item) => item['id'])).toEqual([id]);
    // A manager who asked may not approve their own request.
    const own = await deal({ contact: contacts.fresh, won: true });
    const mine = await ask(own, people.managerA);
    const self = await decide(String(mine.body['id']), 'approve');
    expect(self.status).toBe(403);
    expect(self.body['code']).toBe('SELF_APPROVAL');
    expect(
      (await decide(String(mine.body['id']), 'reject', people.managerA, { reason: 'x' })).status,
    ).toBe(403);
  });

  it('sends an approved request once: a new customer, then the proforma, one audit row per call', async () => {
    const [pending] = (await call(people.managerA, 'GET /sales/erp-writes')).body[
      'items'
    ] as Json[];
    const id = String(pending?.['id']);
    erp.on('POST /persons', { json: { Result: { Id: 'c-9' } } });
    erp.on('POST /proformas', { json: { Result: { Id: 'pf-1', Number: '1403-0012' } } });
    const approved = await decide(id, 'approve');
    expect(approved.body).toMatchObject({ status: 'approved', decided_by: expect.any(String) });
    erp.requests.length = 0;
    expect(await send()).toBe(1);
    expect(await send()).toBe(0);
    expect(erp.requests.map((request) => request.path)).toEqual(['/persons', '/proformas']);
    expect(JSON.parse(erp.requests[0]?.body ?? '{}')).toEqual({
      Name: 'علی رضایی',
      Mobile: '+989125550000',
    });
    expect(JSON.parse(erp.requests[1]?.body ?? '{}')).toEqual({
      Customer: 'c-9',
      Ref: id,
      Items: [{ Product: 'p-1', Qty: 2 }],
    });
    expect(await calls(id)).toEqual(['write_customer', 'write_proforma']);
    const [shown] = (await call(people.agentA, `GET /deals/${wonDeal}/erp-writes`)).body[
      'items'
    ] as Json[];
    expect(shown).toMatchObject({
      status: 'sent',
      proforma_number: '1403-0012',
      customer_created: true,
    });
    // A deal reaches the ERP once: a sent request blocks a new one.
    expect((await ask(wonDeal)).body['code']).toBe('WRITE_OPEN');
  });

  it('reuses a known customer: one call and one audit row; a rejected request calls nothing', async () => {
    const matched = await deal({ contact: contacts.known, won: true });
    const id = String((await ask(matched)).body['id']);
    await decide(id, 'approve');
    erp.requests.length = 0;
    await send();
    expect(erp.requests.map((request) => request.path)).toEqual(['/proformas']);
    expect(JSON.parse(erp.requests[0]?.body ?? '{}')['Customer']).toBe('c-1');
    expect(await calls(id)).toEqual(['write_proforma']);
    // The customer Lavin created for the first contact is reused, not created again.
    const second = await deal({ contact: contacts.fresh, won: true });
    const again = String((await ask(second)).body['id']);
    const rejected = await decide(again, 'reject', people.managerA, { reason: 'تخفیف بیش از حد' });
    expect(rejected.body).toMatchObject({ status: 'rejected', reject_reason: 'تخفیف بیش از حد' });
    erp.requests.length = 0;
    expect(await send()).toBe(0);
    expect(erp.requests).toEqual([]);
    const reused = String((await ask(second)).body['id']);
    await decide(reused, 'approve');
    await send();
    expect(erp.requests.map((request) => request.path)).toEqual(['/proformas']);
    expect(JSON.parse(erp.requests[0]?.body ?? '{}')['Customer']).toBe('c-9');
  });

  it('keeps a failed write failed with a short code until a new request is approved', async () => {
    erp.on('POST /proformas', { status: 500 });
    const failing = await deal({ contact: contacts.fresh, won: true });
    const id = String((await ask(failing)).body['id']);
    await decide(id, 'approve');
    erp.requests.length = 0;
    expect(await send()).toBe(1);
    expect(await send()).toBe(0);
    expect(erp.requests).toHaveLength(1);
    const [failed] = (await call(people.agentA, `GET /deals/${failing}/erp-writes`)).body[
      'items'
    ] as Json[];
    expect(failed).toMatchObject({ id, status: 'failed', failure: 'proforma_http_500' });
    expect((await decide(id, 'approve')).body['code']).toBe('WRITE_NOT_PENDING');
    expect((await ask(failing)).status).toBe(201);
    const audit = await pool.query<{ outcome: string }>(
      `SELECT outcome FROM logs.audit_event WHERE tenant_id = $1 AND action = 'sales.erp_write.send'
        AND entity_id = $2`,
      [tenant, id],
    );
    expect(audit.rows.map((row) => row.outcome)).toEqual(['error']);
  });
});
