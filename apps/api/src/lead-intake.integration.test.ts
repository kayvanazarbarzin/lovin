// @integration — T-105 lead intake on real Corteza: Idempotency-Key (one lead per key, also for
// concurrent duplicates), consent for marketing intake (422 without, a cust.consent record with),
// and UTM round-trip.
import { randomUUID } from 'node:crypto';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { audienceQuery } from './modules/broadcasts/index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, people, pool, tenant } = api;
afterAll(() => api.stop(), 120_000);

const named = async (text: string) =>
  (
    (await call(people.managerA, `GET /leads?q=${encodeURIComponent(text)}`)).body[
      'items'
    ] as Json[]
  ).length;

describe('T-105 lead intake', () => {
  it('the same Idempotency-Key twice → one lead; the key with another body → 409', async () => {
    const key = { 'idempotency-key': randomUUID() };
    const body = { full_name: 'تکراری یکم', phone: '09120000001', source: 'phone' };
    const first = await call(people.agentA, 'POST /leads', body, key);
    expect(first.status).toBe(201);
    const again = await call(people.agentA, 'POST /leads', body, key);
    expect(again.status).toBe(200);
    expect(again.body['id']).toBe(first.body['id']);
    const reused = await call(people.agentA, 'POST /leads', { ...body, phone: '09120000002' }, key);
    expect(reused).toMatchObject({ status: 409, body: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    expect(await named('تکراری یکم')).toBe(1);
  });

  it('two concurrent requests with one key create one lead', async () => {
    const key = { 'idempotency-key': randomUUID() };
    const body = { full_name: 'همزمانی دوم', source: 'api' };
    const results = await Promise.all(
      [1, 2].map(() => call(people.agentA, 'POST /leads', body, key)),
    );
    const statuses = results.map((result) => result.status).sort();
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect([200, 409]).toContain(statuses.find((status) => status !== 201));
    expect(await named('همزمانی دوم')).toBe(1);
  });

  it('marketing intake without consent → 422; with consent the record is linked', async () => {
    const refused = [
      { full_name: 'فرم', source: 'form' },
      { full_name: 'کمپین', source: 'phone', campaign_id: randomUUID() },
      { full_name: 'یو تی ام', source: 'phone', utm: { source: 'instagram' } },
    ];
    for (const body of refused) {
      const response = await call(people.agentA, 'POST /leads', body);
      expect(response).toMatchObject({ status: 422, body: { code: 'CONSENT_REQUIRED' } });
    }
    const consent = { marketing: true, evidence: { form: 'landing-1', ip_hash: 'x1' } };
    const accepted = await call(people.agentA, 'POST /leads', {
      full_name: 'با رضایت',
      source: 'form',
      consent,
    });
    expect(accepted.status).toBe(201);
    const { rows } = await pool.query(
      'SELECT purpose, granted, channel, evidence FROM cust.consent WHERE tenant_id = $1 AND id = $2',
      [tenant, accepted.body['consent_id']],
    );
    expect(rows[0]).toEqual({
      purpose: 'marketing',
      granted: true,
      channel: 'form',
      evidence: consent.evidence,
    });
    const plain = await call(people.agentA, 'POST /leads', { full_name: 'تلفنی', source: 'phone' });
    expect(plain).toMatchObject({ status: 201, body: { consent_id: null } });
  });

  it('UTM fields round-trip', async () => {
    const utm = {
      source: 'google',
      medium: 'cpc',
      campaign: 'nowruz-1405',
      term: 'نرم افزار CRM',
      content: 'banner-a',
    };
    const created = await call(people.agentA, 'POST /leads', {
      full_name: 'یو تی ام کامل',
      source: 'website',
      utm,
      consent: { marketing: false, evidence: { form: 'newsletter' } },
    });
    expect(created).toMatchObject({ status: 201, body: { utm } });
    const read = await call(people.agentA, `GET /leads/${String(created.body['id'])}`);
    expect(read.body['utm']).toEqual(utm);
  });
});

/** The lead's consent rows (marked by their evidence), by channel. */
async function consentRows(evidence: object) {
  const { rows } = await pool.query<Json>(
    `SELECT id, channel, address, granted, evidence FROM cust.consent
      WHERE tenant_id = $1 AND purpose = 'marketing' AND evidence = $2::jsonb ORDER BY channel`,
    [tenant, evidence],
  );
  return rows;
}

const withoutId = (rows: Json[]) => rows.map(({ id: _id, ...row }) => row);

/** The broadcast audience's verdict on email for one projected contact (null = may be sent). */
async function emailVerdict(contactId: string) {
  const query = audienceQuery({
    tenantId: tenant,
    channel: 'email',
    cap: { period_days: 7, max_messages: 10 },
    candidates: (first) => ({ text: `SELECT $${first}::text AS contact_id`, values: [contactId] }),
  });
  const { rows } = await pool.query<{ reason: string | null }>(query.text, query.values);
  return rows[0]?.reason;
}

describe('T-567 marketing consent per address', () => {
  it('records one row per address of the lead; the audience reaches its email', async () => {
    const evidence = { form: 'landing-567', ip_hash: 'x567' };
    const created = await call(people.agentA, 'POST /leads', {
      full_name: 'نشانی‌دار',
      email: 'Sara.Ahmadi@Example.com',
      phone: '0912 123 4567',
      source: 'website',
      consent: { marketing: true, evidence },
    });
    expect(created.status).toBe(201);
    const rows = await consentRows(evidence);
    expect(withoutId(rows)).toEqual([
      { channel: 'email', address: 'sara.ahmadi@example.com', granted: true, evidence },
      { channel: 'sms', address: '+989121234567', granted: true, evidence },
    ]);
    expect(created.body['consent_id']).toBe(rows[0]?.['id']);

    // The lead later becomes a contact with the same email: the opt-in reaches it.
    await pool.query(
      `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, fields, changed_at)
       VALUES ($1, 'contact', '567001', 1, $2, now())`,
      [tenant, { title: 'سارا احمدی', email: 'sara.ahmadi@example.com' }],
    );
    expect(await emailVerdict('567001')).toBeNull();
  });

  it('records a refusal on the address too', async () => {
    const evidence = { form: 'landing-567-no' };
    const created = await call(people.agentA, 'POST /leads', {
      full_name: 'بدون رضایت',
      phone: '09129876543',
      source: 'form',
      consent: { marketing: false, evidence },
    });
    expect(created.status).toBe(201);
    expect(withoutId(await consentRows(evidence))).toEqual([
      { channel: 'sms', address: '+989129876543', granted: false, evidence },
    ]);
  });
});
