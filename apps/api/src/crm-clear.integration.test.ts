// @integration — T-581: a PATCH clears contact and account fields with `null` on real Corteza.
// The cleared fields leave the record, the projection (null there) and the account filter; the
// audit names them; the name and an account's country cannot be cleared (400); a stored province
// outside the list (an older account) can be cleared, as it is not checked once cleared; a change
// refused with 422 is not written.
import { loadAccess } from '@lavin/authz';
import { syncEntity } from '@lavin/crm-adapter';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, people, pool, projection, teamA, tenant } = api;
afterAll(() => api.stop(), 120_000);

const manager = people.managerA;

async function projected(entity: 'account' | 'contact', crmRef: unknown) {
  await syncEntity(projection, entity, true);
  const { rows } = await pool.query<{ fields: Json }>(
    'SELECT fields FROM sale.crm_record WHERE tenant_id = $1 AND entity = $2 AND record_id = $3',
    [tenant, entity, crmRef],
  );
  return rows[0]?.fields;
}

async function auditedFields(action: string, id: string) {
  const { rows } = await pool.query<{ changes: Json }>(
    `SELECT changes FROM logs.audit_event
      WHERE tenant_id = $1 AND action = $2 AND entity_id = $3 AND outcome = 'success'
      ORDER BY seq DESC LIMIT 1`,
    [tenant, action, id],
  );
  return rows[0]?.changes['fields'] as string[] | undefined;
}

const FULL = {
  name: 'شرکت آرین',
  customer_type: 'company',
  tier: 'key',
  industry: 'manufacturing',
  country: 'IR',
  province: 'tehran',
  city: 'تهران',
  postal_code: '1314567890',
  address_line: 'خیابان آزادی',
};
const CLEARED = ['customer_type', 'tier', 'industry', 'province', 'city', 'postal_code'];

describe('T-581 clearing CRM fields', () => {
  it('clears account fields, keeps the rest, and the audit names the cleared ones', async () => {
    const created = await call(manager, 'POST /accounts', FULL);
    expect(created.status).toBe(201);
    const id = String(created.body['id']);
    const body = Object.fromEntries(CLEARED.map((field) => [field, null]));
    const edited = await call(manager, `PATCH /accounts/${id}`, body, {
      'if-match': created.etag,
    });
    expect(edited.status).toBe(200);
    for (const field of CLEARED) expect(edited.body).not.toHaveProperty(field);
    expect(edited.body).toMatchObject({ name: 'شرکت آرین', country: 'IR' });
    expect(edited.body['address_line']).toBe('خیابان آزادی');
    const fields = await projected('account', created.body['crm_ref']);
    for (const field of CLEARED) expect(fields?.[field] ?? null).toBeNull();
    expect(fields?.['address_line']).toBe('خیابان آزادی');
    expect(new Set(await auditedFields('crm.account.edit', id))).toEqual(new Set(CLEARED));
    const read = await call(manager, `GET /accounts/${id}`);
    expect(read.body).not.toHaveProperty('province');
    // An Iranian address is checked as it will be stored: no province is fine.
    const coded = await call(
      manager,
      `PATCH /accounts/${id}`,
      { postal_code: '1314567890' },
      { 'if-match': edited.etag },
    );
    expect(coded.status).toBe(200);
  });

  it('refuses to clear the name or an account country', async () => {
    const created = await call(manager, 'POST /accounts', { name: 'شرکت ماندگار' });
    const id = String(created.body['id']);
    for (const body of [{ name: null }, { country: null }]) {
      const refused = await call(manager, `PATCH /accounts/${id}`, body, {
        'if-match': created.etag,
      });
      expect(refused.status).toBe(400);
    }
    const contact = await call(manager, 'POST /contacts', { name: 'مریم' });
    const nameless = await call(
      manager,
      `PATCH /contacts/${String(contact.body['id'])}`,
      { name: null },
      { 'if-match': contact.etag },
    );
    expect(nameless.status).toBe(400);
  });

  it("clears a contact's phone and e-mail and unlinks it from its account", async () => {
    const account = await call(manager, 'POST /accounts', { name: 'شرکت پیوند' });
    const accountId = String(account.body['id']);
    const created = await call(manager, 'POST /contacts', {
      name: 'نگار',
      phone: '09121234567',
      email: 'negar@example.ir',
      account_id: accountId,
    });
    expect(created.status).toBe(201);
    const id = String(created.body['id']);
    const linked = await call(manager, `GET /contacts?account_id=${accountId}`);
    expect((linked.body['items'] as Json[]).map((item) => item['id'])).toEqual([id]);
    const edited = await call(
      manager,
      `PATCH /contacts/${id}`,
      { phone: null, email: null, account_id: null },
      { 'if-match': created.etag },
    );
    expect(edited.status).toBe(200);
    for (const field of ['phone', 'email', 'account_id'])
      expect(edited.body).not.toHaveProperty(field);
    expect(edited.body['name']).toBe('نگار');
    const fields = await projected('contact', created.body['crm_ref']);
    for (const field of ['phone', 'email', 'account_id'])
      expect(fields?.[field] ?? null).toBeNull();
    const unlinked = await call(manager, `GET /contacts?account_id=${accountId}`);
    expect(unlinked.body['items']).toEqual([]);
    expect(new Set(await auditedFields('crm.contact.edit', id))).toEqual(
      new Set(['phone', 'email', 'account_id']),
    );
  });

  it('clears a stored province outside the list, which a change cannot set', async () => {
    const access = await loadAccess(pool, {
      kind: 'user',
      subject: manager.subject,
      tenantId: tenant,
      groups: [],
    });
    const old = await projection.crm.create(
      access,
      'account',
      { title: 'حساب استان قدیمی', country: 'IR', province: 'تهران' },
      { teamId: teamA, ownerUserId: manager.id },
    );
    const listed = (await call(manager, 'GET /accounts?q=استان')).body['items'] as Json[];
    const record = listed.find((item) => item['crm_ref'] === old?.id);
    const id = String(record?.['id']);
    const etag = `"${String(record?.['version'])}"`;
    const keptBad = await call(
      manager,
      `PATCH /accounts/${id}`,
      { postal_code: '1314567890' },
      {
        'if-match': etag,
      },
    );
    expect([keptBad.status, keptBad.body['code']]).toEqual([422, 'INVALID_PROVINCE']);
    // A refused change is not written (before T-581 it was, after the 422).
    const unchanged = await call(manager, `GET /accounts/${id}`);
    expect(unchanged.etag).toBe(etag);
    expect(unchanged.body).not.toHaveProperty('postal_code');
    const refused = await call(manager, 'POST /accounts', {
      name: 'شرکت ردشده',
      province: 'ناشناخته',
    });
    expect([refused.status, refused.body['code']]).toEqual([422, 'INVALID_PROVINCE']);
    expect((await call(manager, 'GET /accounts?q=ردشده')).body['items']).toEqual([]);
    const cleared = await call(
      manager,
      `PATCH /accounts/${id}`,
      { province: null },
      {
        'if-match': etag,
      },
    );
    expect(cleared.status).toBe(200);
    expect(cleared.body).not.toHaveProperty('province');
  });
});
