// @integration — T-542 reads on real Corteza: a deal's quotes and contracts (latest version, newest
// first) for those who see the deal and each kind; a document's version history; a version's PDF
// for staff once rendered (409 before). Outside the caller's scope: 404 + audit; no grant: 403.
import { randomBytes, randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import { kekFromBytes } from '@lavin/settings';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, expect, it } from 'vitest';
import { salesRoutes } from './modules/sales/index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const kek = kekFromBytes(randomBytes(32));
const api = await startCrmApi(({ pool, audit, crm }) => [salesRoutes({ pool, audit, crm, kek })]);
const { call, denied, people, pool, tenant, teamA, projection } = api;
afterAll(() => api.stop(), 120_000);

const manager = people.managerA;
const access = await loadAccess(pool, {
  kind: 'user',
  groups: [],
  subject: manager.subject,
  tenantId: tenant,
});
const record = await projection.crm.create(
  access,
  'deal',
  { title: 'سرور سازمانی' },
  { teamId: teamA, ownerUserId: manager.id },
);
if (!record) throw new Error('deal not created');
const dealId = recordAggregateId(tenant, 'deal', record.id);

async function issue(template: 'quote' | 'contract', title: string) {
  const body = { deal_id: dealId, title, template_key: template, paragraphs: ['متن'] };
  const issued = await call(
    manager,
    'POST /sales/documents',
    { ...body, discount_percent: 5 },
    { 'idempotency-key': randomUUID() },
  );
  expect(issued.status).toBe(201);
  return String(issued.body['id']);
}

const quote = await issue('quote', 'پیش‌فاکتور سرور');
const contract = await issue('contract', 'قرارداد سرور');

it("lists the deal's quotes and contracts, newest first, only for those who see the deal", async () => {
  const listed = await call(manager, `GET /deals/${dealId}/documents`);
  expect(listed.status).toBe(200);
  const items = listed.body['items'] as Json[];
  expect(items.map((item) => [item['id'], item['kind'], item['state'], item['version']])).toEqual([
    [contract, 'contract', 'draft', 1],
    [quote, 'quote', 'draft', 1],
  ]);
  expect((await call(people.outsider, `GET /deals/${dealId}/documents`)).status).toBe(403);
  expect((await call(people.managerB, `GET /deals/${dealId}/documents`)).status).toBe(404);
  expect(await denied(people.managerB, 'sale.document.access')).toBeGreaterThanOrEqual(1);
});

it('shows the version history and serves a rendered PDF to staff only', async () => {
  const revised = await call(
    manager,
    `POST /sales/documents/${quote}/versions`,
    { version: 1, paragraphs: ['متن تازه'], discount_percent: 8 },
    { 'idempotency-key': randomUUID() },
  );
  expect(revised.body).toMatchObject({ version: 2, state: 'draft' });
  const history = await call(manager, `GET /sales/documents/${quote}/versions`);
  expect(history.status).toBe(200);
  expect(
    (history.body['items'] as Json[]).map((item) => [
      item['version'],
      item['state'],
      item['pdf_ready'],
      item['discount_percent'],
    ]),
  ).toEqual([
    [2, 'draft', false, 8],
    [1, 'superseded', false, 5],
  ]);
  const pdf = `GET /sales/documents/${quote}/versions/1/pdf`;
  expect((await call(manager, pdf)).body).toMatchObject({ code: 'DOCUMENT_PDF_NOT_READY' });
  await pool.query(
    'UPDATE sale.document_version SET pdf = $3 WHERE tenant_id = $1 AND document_id = $2 AND version = 1',
    [tenant, quote, Buffer.from('%PDF-1.7 test')],
  );
  const served = await call(manager, pdf);
  expect([served.status, served.type]).toEqual([200, 'application/pdf']);
  expect(served.bytes.subarray(0, 5).toString()).toBe('%PDF-');
  const versions = await call(manager, `GET /sales/documents/${quote}/versions`);
  expect((versions.body['items'] as Json[]).at(-1)?.['pdf_ready']).toBe(true);
  expect((await call(manager, `GET /sales/documents/${quote}/versions/9/pdf`)).status).toBe(404);
  expect((await call(people.managerB, pdf)).status).toBe(404);
  expect((await call(people.managerB, `GET /sales/documents/${quote}/versions`)).status).toBe(404);
  expect((await call(people.outsider, pdf)).status).toBe(403);
});
