// @integration — T-541 API on real Corteza: the board picker lists the published pipelines with
// names in the user's language; PATCH /deals/{id} edits title, amount and links with If-Match
// (412 when stale), refuses a link the editor cannot see (422) and a deal outside the edit scope
// (404 + audit); the stage is not editable here.
import { PIPELINES_KEY, type Pipeline } from '@lavin/settings';
import { createPerson, disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { startCrmApi, type Json } from './test-support/crm.ts';
import { catalogueCheck } from './test-support/plugins.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, denied, people, pool, tenant, issuer } = api;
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

async function publish() {
  const path = '/admin/settings/' + PIPELINES_KEY;
  const value = { pipelines: [pipeline] };
  const proposed = await call(operator, `PUT ${path}`, { value }, { 'if-match': '0' });
  expect(proposed.status).toBe(202);
  const version = Number(proposed.body['version']);
  expect((await call(approver, `POST ${path}/approve`, { version })).status).toBe(200);
}
await publish();

const patch = (who: typeof people.managerA, deal: Json, body: Json, version = deal['version']) =>
  call(who, `PATCH /deals/${String(deal['id'])}`, body, {
    'content-type': 'application/merge-patch+json',
    'if-match': `"${String(version)}"`,
  });

describe('T-541 deal API', () => {
  it('lists the published pipelines with localized names', async () => {
    const listed = await call(people.agentA, 'GET /deals/boards');
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual({ items: [{ key: 'b2b', name: 'فروش سازمانی' }] });
    expect((await call(people.outsider, 'GET /deals/boards')).status).toBe(403);
  });

  it('edits title, amount and links; stale is 412; the stage is not a field here', async () => {
    const created = await call(people.managerA, 'POST /deals', {
      title: 'قرارداد',
      pipeline_key: 'b2b',
    });
    const contact = await call(people.managerA, 'POST /contacts', { name: 'علی رضایی' });
    const contract = await catalogueCheck(pool, tenant, 'contact.created.v1'); // T-546
    expect(contract.checked).toBeGreaterThan(0);
    expect(contract.refused).toEqual([]);
    const edited = await patch(people.managerA, created.body, {
      title: 'قرارداد سالانه',
      amount: 2500,
      contact_id: contact.body['id'],
    });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({
      title: 'قرارداد سالانه',
      amount: 2500,
      contact_id: contact.body['id'],
      stage_id: 'new',
    });
    const cleared = await patch(people.managerA, edited.body, { contact_id: null, amount: null });
    expect(cleared.body).toMatchObject({ contact_id: null, amount: null });
    expect((await patch(people.managerA, created.body, { title: 'دیر' })).status).toBe(412);
    const stage = await patch(people.managerA, cleared.body, { stage_id: 'won' });
    expect(stage.status).toBe(400);
  });

  it('refuses a link the editor cannot see (422) and a deal outside the scope (404)', async () => {
    const created = await call(people.managerA, 'POST /deals', {
      title: 'الف',
      pipeline_key: 'b2b',
    });
    const hidden = await call(people.managerB, 'POST /contacts', { name: 'مخاطب تیم ب' });
    const unknown = await patch(people.managerA, created.body, { contact_id: hidden.body['id'] });
    expect(unknown.status).toBe(422);
    expect(unknown.body['code']).toBe('UNKNOWN_CONTACT');
    const outside = await patch(people.managerB, created.body, { title: 'ب' });
    expect(outside.status).toBe(404);
    expect(await denied(people.managerB, 'crm.deal.edit')).toBeGreaterThan(0);
    const audited = await pool.query(
      "SELECT 1 FROM logs.audit_event WHERE tenant_id = $1 AND action = 'crm.deal.edit' AND outcome = 'success'",
      [tenant],
    );
    expect(audited.rowCount).toBeGreaterThan(0);
  });
});
