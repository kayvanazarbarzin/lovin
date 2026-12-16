// @integration — T-554 on real Corteza: product lines on a deal come only from live synced ERP
// products with a price, share one currency and keep the price they were added with; totals and VAT
// (organization setting) are computed in numeric; If-Match guards the set (412); the worker copies
// the net total to the deal's amount and a manual amount edit is refused while lines exist; another
// team's deal is 404 + audit; everything is 404 FEATURE_DISABLED while `feature.sales.erp` is off.
import { createPerson, disableRyukOnWindows } from '@lavin/test-kit';
import { PIPELINES_KEY, type Pipeline } from '@lavin/settings';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dealAmountConsumer, dealLineRoutes } from './modules/sales/index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';
import { deliverLatest } from './test-support/plugins.ts';

disableRyukOnWindows();
const api = await startCrmApi((deps) => [dealLineRoutes(deps)]);
const { call, denied, people, pool, tenant, issuer, projection } = api;
const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
afterAll(() => api.stop(), 120_000);

const pipeline: Pipeline = {
  key: 'b2b',
  name: { fa: 'فروش سازمانی', en: 'Enterprise sales' },
  stages: [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
  ],
  transitions: { new: ['won'] },
};
const PRODUCTS: [string, Json, boolean?][] = [
  [
    'p-1',
    { id: 'p-1', name: 'کالای یک', code: 'K1', unit: 'عدد', price: '1,200,000', currency: 'IRR' },
  ],
  ['p-2', { id: 'p-2', name: 'خدمت دو', price: '۲۵۰۰۰۰٫۵', currency: 'IRR' }],
  ['p-3', { id: 'p-3', name: 'بی‌قیمت', currency: 'IRR' }],
  ['p-4', { id: 'p-4', name: 'وارداتی', price: '10', currency: 'USD' }],
  ['p-5', { id: 'p-5', name: 'حذف‌شده', price: '5', currency: 'IRR' }, true],
];

async function setting(key: string, value: string) {
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
       activated_at) VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
    [key, tenant, value, operator.id],
  );
}

async function publishPipeline() {
  const path = '/admin/settings/' + PIPELINES_KEY;
  const proposed = await call(
    operator,
    `PUT ${path}`,
    { value: { pipelines: [pipeline] } },
    {
      'if-match': '0',
    },
  );
  const version = Number(proposed.body['version']);
  expect((await call(approver, `POST ${path}/approve`, { version })).status).toBe(200);
}

const put = (deal: string, lines: Json[], version: number, who = people.managerA) =>
  call(who, `PUT /deals/${deal}/lines`, { lines }, { 'if-match': `"${version}"` });
let deal = '';

beforeAll(async () => {
  await publishPipeline();
  for (const [id, fields, deleted] of PRODUCTS)
    await pool.query(
      `INSERT INTO sale.erp_record (tenant_id, entity, external_id, fields, synced_at, deleted)
       VALUES ($1, 'product', $2, $3, now(), $4)`,
      [tenant, id, JSON.stringify(fields), deleted ?? false],
    );
  const created = await call(people.managerA, 'POST /deals', {
    title: 'سفارش',
    pipeline_key: 'b2b',
  });
  deal = String(created.body['id']);
}, 300_000);

describe('T-554 deal product lines', () => {
  it('answers 404 FEATURE_DISABLED while the ERP flag is off', async () => {
    const off = await call(people.managerA, `GET /deals/${deal}/lines`);
    expect(off.status).toBe(404);
    expect(off.body['code']).toBe('FEATURE_DISABLED');
    await setting('feature.sales.erp', 'true');
    await setting('sales.vat', JSON.stringify({ percent: 10 }));
  });

  it('saves lines from live priced products with numeric totals and VAT, then 412 when stale', async () => {
    const empty = await call(people.managerA, `GET /deals/${deal}/lines`);
    expect(empty.body).toMatchObject({ version: 0, lines: [], net_total: 0 });
    const lines = [
      { product_id: 'p-1', quantity: 2, discount_percent: 10 },
      { product_id: 'p-2', quantity: 1.5 },
    ];
    const saved = await put(deal, lines, 0);
    expect(saved.status).toBe(200);
    expect(saved.etag).toBe('"1"');
    expect(saved.body).toMatchObject({
      version: 1,
      currency: 'IRR',
      net_total: 2_535_000.75,
      vat_percent: 10,
      vat: 253_500.08,
      gross_total: 2_788_500.83,
    });
    expect(saved.body['lines']).toMatchObject([
      { line_no: 1, name: 'کالای یک', code: 'K1', unit_price: 1_200_000, net: 2_160_000 },
      { line_no: 2, name: 'خدمت دو', unit_price: 250_000.5, discount_percent: 0, net: 375_000.75 },
    ]);
    expect((await put(deal, lines, 0)).status).toBe(412);
  });

  it('refuses unknown, deleted, unpriced, duplicate and foreign-currency products', async () => {
    const codes = async (lines: Json[]) => (await put(deal, lines, 1)).body['code'];
    expect(await codes([{ product_id: 'nope', quantity: 1 }])).toBe('UNKNOWN_PRODUCT');
    expect(await codes([{ product_id: 'p-5', quantity: 1 }])).toBe('UNKNOWN_PRODUCT');
    expect(await codes([{ product_id: 'p-3', quantity: 1 }])).toBe('PRODUCT_WITHOUT_PRICE');
    const twice = [
      { product_id: 'p-2', quantity: 1 },
      { product_id: 'p-2', quantity: 2 },
    ];
    expect(await codes(twice)).toBe('DUPLICATE_PRODUCT');
    const mixed = [
      { product_id: 'p-1', quantity: 1 },
      { product_id: 'p-4', quantity: 1 },
    ];
    expect(await codes(mixed)).toBe('CURRENCY_MISMATCH');
    expect((await put(deal, [{ product_id: 'p-1', quantity: 0.0001 }], 1)).status).toBe(400);
  });

  it('keeps the price a line was added with when the ERP price changes', async () => {
    await pool.query(
      `UPDATE sale.erp_record SET fields = fields || '{"price": "1500000"}'
        WHERE tenant_id = $1 AND entity = 'product' AND external_id = 'p-1'`,
      [tenant],
    );
    const kept = await put(deal, [{ product_id: 'p-1', quantity: 1 }], 1);
    expect(kept.body).toMatchObject({ version: 2, net_total: 1_200_000 });
    const again = await put(deal, [{ product_id: 'p-1', quantity: 3, discount_percent: 12.5 }], 2);
    expect(again.body).toMatchObject({ version: 3, net_total: 3_150_000 });
  });

  it('copies the net total to the deal amount and refuses a manual amount while lines exist', async () => {
    await deliverLatest(
      pool,
      dealAmountConsumer(tenant, projection.crm).handler,
      'sale.deal_lines.changed.v1',
    );
    const read = await call(people.managerA, `GET /deals/${deal}`);
    expect(read.body['amount']).toBe(3_150_000);
    const patch = (body: Json) =>
      call(people.managerA, `PATCH /deals/${deal}`, body, {
        'if-match': `"${String(read.body['version'])}"`,
      });
    const refused = await patch({ amount: 1 });
    expect(refused.status).toBe(409);
    expect(refused.body['code']).toBe('AMOUNT_FROM_LINES');
    expect((await patch({ title: 'سفارش سالانه' })).status).toBe(200);
    const audit = await pool.query(
      `SELECT changes FROM logs.audit_event WHERE tenant_id = $1 AND action = 'sales.deal_lines.edit'
        ORDER BY (changes->>'version')::int`,
      [tenant],
    );
    expect(audit.rows.map((row: { changes: Json }) => row.changes['version'])).toEqual([1, 2, 3]);
  });

  it('is 404 + audit for another team, 403 without the permission, and lists live products', async () => {
    expect((await call(people.managerB, `GET /deals/${deal}/lines`)).status).toBe(404);
    expect((await put(deal, [], 3, people.managerB)).status).toBe(404);
    expect(await denied(people.managerB, 'sales.deal_lines.edit')).toBeGreaterThan(0);
    expect((await call(people.outsider, `GET /deals/${deal}/lines`)).status).toBe(403);
    expect((await call(people.outsider, 'GET /sales/erp-products')).status).toBe(403);
    const found = await call(
      people.managerA,
      `GET /sales/erp-products?q=${encodeURIComponent('كالا')}`,
    );
    expect(found.body['items']).toEqual([
      { id: 'p-1', name: 'کالای یک', code: 'K1', unit: 'عدد', price: 1_500_000, currency: 'IRR' },
    ]);
    const all = (await call(people.managerA, 'GET /sales/erp-products')).body['items'] as Json[];
    expect(all.map((item) => item['id']).sort()).toEqual(['p-1', 'p-2', 'p-3', 'p-4']);
  });
});
