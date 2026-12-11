// @integration — T-536: account classification and address on real Corteza. Every field goes
// API → Corteza → projection; Persian digits and letters are normalised; a postal code, province or
// type outside the rules is 422; the tenant's stored list decides; older accounts still read/edit.
import { loadAccess } from '@lavin/authz';
import { syncEntity } from '@lavin/crm-adapter';
import { activateVersion, CATALOG, insertVersion, settingRef } from '@lavin/settings';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, people, pool, projection, teamA, tenant } = api;
afterAll(() => api.stop(), 120_000);

const FULL = {
  name: 'شركت فولاد',
  customer_type: 'company',
  tier: 'key',
  industry: 'manufacturing',
  country: 'ir',
  province: 'tehran',
  city: 'تهران',
  postal_code: '۱۳۱۴۵-۶۷۸۹۰',
  address_line: 'خيابان آزادي، پلاك ۱۲',
};

async function projected(crmRef: unknown) {
  await syncEntity(projection, 'account', true);
  const { rows } = await pool.query<{ fields: Json }>(
    "SELECT fields FROM sale.crm_record WHERE tenant_id = $1 AND entity = 'account' AND record_id = $2",
    [tenant, crmRef],
  );
  return rows[0]?.fields;
}

async function storeList(key: string, value: unknown) {
  const definition = CATALOG.find((item) => item.key === key);
  if (!definition) throw new Error(`unknown setting ${key}`);
  const ref = settingRef(definition, tenant, 'prod');
  const client = await pool.connect();
  try {
    const version = await insertVersion(client, ref, {
      value,
      actorId: people.managerA.id,
      status: 'draft',
    });
    await activateVersion(client, ref, version.id, { from: 'draft', replaced: 'superseded' });
  } finally {
    client.release();
  }
}

describe('T-536 account classification and address', () => {
  it('stores every field normalised through Corteza into the projection, and edits them', async () => {
    const created = await call(people.managerA, 'POST /accounts', FULL);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: 'شرکت فولاد',
      country: 'IR',
      postal_code: '1314567890',
      address_line: 'خیابان آزادی، پلاک 12',
    });
    const id = String(created.body['id']);
    const edited = await call(
      people.managerA,
      `PATCH /accounts/${id}`,
      { tier: 'strategic', province: 'alborz', city: 'كرج' },
      { 'if-match': created.etag },
    );
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ tier: 'strategic', province: 'alborz', city: 'کرج' });
    expect(await projected(created.body['crm_ref'])).toMatchObject({
      title: 'شرکت فولاد',
      customer_type: 'company',
      tier: 'strategic',
      industry: 'manufacturing',
      country: 'IR',
      province: 'alborz',
      city: 'کرج',
      postal_code: '1314567890',
    });
    const filtered = await call(people.managerA, 'GET /accounts?tier=strategic&province=alborz');
    expect((filtered.body['items'] as Json[]).map((item) => item['id'])).toEqual([id]);
  });

  it('refuses a bad postal code, an unknown province and values outside the lists with 422', async () => {
    const refused = async (body: Json) => {
      const response = await call(people.managerA, 'POST /accounts', { name: 'رد', ...body });
      return [response.status, response.body['code']];
    };
    expect(await refused({ postal_code: '12345' })).toEqual([422, 'INVALID_POSTAL_CODE']);
    expect(await refused({ province: 'تهران' })).toEqual([422, 'INVALID_PROVINCE']);
    expect(await refused({ customer_type: 'vip' })).toEqual([422, 'UNKNOWN_CUSTOMER_TYPE']);
    expect(await refused({ tier: 'gold' })).toEqual([422, 'UNKNOWN_TIER']);
    expect(await refused({ country: 'IRN' })).toEqual([400, 'VALIDATION_FAILED']);
    const abroad = await call(people.managerA, 'POST /accounts', {
      name: 'Siemens',
      country: 'DE',
      province: 'Bayern',
      postal_code: '80333',
    });
    expect(abroad.status).toBe(201);
    const toIran = await call(
      people.managerA,
      `PATCH /accounts/${String(abroad.body['id'])}`,
      { country: 'IR' },
      { 'if-match': abroad.etag },
    );
    expect([toIran.status, toIran.body['code']]).toEqual([422, 'INVALID_PROVINCE']);
  });

  it("the tenant's stored list decides which customer types are allowed", async () => {
    await storeList('crm.customer_types', [{ key: 'vip', label: { fa: 'ویژه', en: 'VIP' } }]);
    const vip = await call(people.managerA, 'POST /accounts', {
      name: 'ویژه',
      customer_type: 'vip',
    });
    expect(vip.status).toBe(201);
    const company = await call(people.managerA, 'POST /accounts', {
      name: 'شرکتی',
      customer_type: 'company',
    });
    expect([company.status, company.body['code']]).toEqual([422, 'UNKNOWN_CUSTOMER_TYPE']);
    const choices = await call(people.agentA, 'GET /accounts/choices');
    expect(choices.status).toBe(200);
    expect(choices.body['customer_types']).toEqual([{ key: 'vip', label: 'ویژه' }]);
    expect((choices.body['tiers'] as Json[]).map((item) => item['key'])).toContain('strategic');
    expect((await call(people.outsider, 'GET /accounts/choices')).status).toBe(403);
  });

  it('an account made before T-536 (no new fields) still reads and edits', async () => {
    const access = await loadAccess(pool, {
      kind: 'user',
      subject: people.managerA.subject,
      tenantId: tenant,
      groups: [],
    });
    const old = await projection.crm.create(
      access,
      'account',
      { title: 'حساب قدیمی', industry: 'فروشگاه زنجیره‌ای' },
      { teamId: teamA, ownerUserId: people.managerA.id },
    );
    const listed = (await call(people.managerA, 'GET /accounts?q=قدیمی')).body['items'] as Json[];
    const record = listed.find((item) => item['crm_ref'] === old?.id);
    expect(record).toMatchObject({ name: 'حساب قدیمی', industry: 'فروشگاه زنجیره‌ای' });
    expect(record?.['country']).toBeUndefined();
    const edited = await call(
      people.managerA,
      `PATCH /accounts/${String(record?.['id'])}`,
      { city: 'شیراز' },
      { 'if-match': `"${String(record?.['version'])}"` },
    );
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ name: 'حساب قدیمی', city: 'شیراز' });
  });
});
