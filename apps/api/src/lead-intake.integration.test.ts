// @integration — T-105 lead intake on real Corteza: Idempotency-Key (one lead per key, also for
// concurrent duplicates), consent for marketing intake (422 without, a cust.consent record with),
// and UTM round-trip.
import { randomUUID } from 'node:crypto';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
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
