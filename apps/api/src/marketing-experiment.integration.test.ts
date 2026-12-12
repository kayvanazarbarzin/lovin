// @integration — T-510 A/B experiments (MKT-009) on a migrated DB with the real matrix and a real
// Corteza (form submissions create leads), behind `feature.marketing.experiments`. 10 000
// simulated ids split within ±2 % of the weights and an id always gets the same variant; the
// stopping rule gives the expected winner and the expected no-winner from seeded counts; no result
// is shown before the sample size is reached; a stopped result never changes; the maximum
// duration stops with no winner; clicks and submissions convert exposed visitors; the public
// routes stay rate limited.
import { createPerson, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assignIndex, subjectHash } from './modules/marketing/experiment-stats.ts';
import { marketingRoutes, stopDueExperiments } from './modules/marketing/index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi(({ pool, audit, crm }) => [
  marketingRoutes({ pool, audit, crm, webUrl: 'https://crm.example.ir' }),
]);
const { call, pool, tenant, teamA, issuer } = api;
afterAll(() => api.stop(), 120_000);

const anonymous = { headers: {} } as unknown as TestPerson;
const ids = { unit: '', campaign: '', touchpoint: '', link: '', form: '', code: '' };
const people = {} as Record<'marketer' | 'analyst', TestPerson>;
const period = { starts_at: '2027-01-01T00:00:00+03:30', ends_at: '2027-03-01T00:00:00+03:30' };

async function seedCampaign() {
  const workspace = await call(people.marketer, 'POST /marketing/workspaces', {
    business_unit_id: ids.unit,
    name: 'آزمایش',
    ...period,
  });
  const campaign = await call(people.marketer, 'POST /campaigns', {
    workspace_id: workspace.body['id'],
    name: 'کمپین آزمایش',
    team_id: teamA,
    ...period,
  });
  ids.campaign = String(campaign.body['id']);
  const touchpoint = await call(people.marketer, `POST /campaigns/${ids.campaign}/touchpoints`, {
    channel: 'website',
    utm: { source: 'site' },
  });
  ids.touchpoint = String(touchpoint.body['id']);
  const link = await call(
    people.marketer,
    `POST /campaigns/${ids.campaign}/touchpoints/${ids.touchpoint}/short-links`,
    { target_url: 'https://example.ir/offer' },
  );
  ids.link = String(link.body['code']);
  const form = await call(people.marketer, `POST /campaigns/${ids.campaign}/lead-forms`, {
    title: 'ثبت‌نام',
    fields: [{ name: 'full_name', required: true }],
    consent_text: 'موافقم.',
  });
  ids.form = String(form.body['id']);
  ids.code = String(form.body['code']);
}

beforeAll(async () => {
  const unit = await pool.query<{ business_unit_id: string }>(
    'SELECT business_unit_id FROM orgs.team WHERE id = $1',
    [teamA],
  );
  ids.unit = String(unit.rows[0]?.business_unit_id);
  const person = (role: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: ids.unit,
      scope: { type: 'business_unit', id: ids.unit },
    });
  people.marketer = await person('marketing_manager');
  people.analyst = await person('analyst');
  await seedCampaign();
}, 120_000);

const variants = (weights: [number, number]) => [
  { key: 'a', text: 'متن اصلی', weight: weights[0], baseline: true },
  { key: 'b', text: 'متن تازه', weight: weights[1], baseline: false },
];
const create = (body: Json) =>
  call(people.marketer, `POST /campaigns/${ids.campaign}/experiments`, body);
const formExperiment = (name: string) =>
  create({
    name,
    target: 'form_cta',
    lead_form_id: ids.form,
    min_sample: 1000,
    max_days: 14,
    variants: variants([50, 50]),
  });
const view = async (id: string) => (await call(people.marketer, `GET /experiments/${id}`)).body;

/** `count` exposures of a variant, the first `converted` of them converted. */
async function seedArm(experimentId: string, key: string, count: number, converted: number) {
  await pool.query(
    `INSERT INTO mktg.experiment_exposure (experiment_id, subject_hash, tenant_id, variant_id,
       converted_at)
     SELECT v.experiment_id, encode(sha256(convert_to($1::text || $2::text || $4::text || ':' || n, 'UTF8')), 'hex'),
            $3, v.id, CASE WHEN n <= $5 THEN now() END
       FROM generate_series(1, $4::int) n
       JOIN mktg.experiment_variant v ON v.experiment_id = $1::uuid AND v.key = $2::text`,
    [experimentId, key, tenant, count, converted],
  );
}

describe('T-510 A/B experiments', () => {
  it('stays off (404) until the tenant turns the flag on', async () => {
    const off = await call(people.marketer, `GET /campaigns/${ids.campaign}/experiments`);
    expect([off.status, off.body['code']]).toEqual([404, 'FEATURE_DISABLED']);
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
         activated_at) VALUES ('feature.marketing.experiments', $1, 'prod', 'true', 1, 'active',
         $2, now())`,
      [tenant, people.marketer.id],
    );
  });

  it('splits 10 000 ids within ±2 % of the weights; an id keeps its variant', async () => {
    const created = await create({
      name: 'متن صفحه',
      target: 'touchpoint_text',
      touchpoint_id: ids.touchpoint,
      min_sample: 500,
      max_days: 14,
      variants: variants([30, 70]),
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = String(created.body['id']);
    const counts = [0, 0];
    for (let n = 0; n < 10_000; n += 1) {
      const index = assignIndex(subjectHash(id, `visitor-${n}`), [30, 70]);
      counts[index] = (counts[index] ?? 0) + 1;
    }
    expect(Math.abs((counts[0] as number) / 10_000 - 0.3)).toBeLessThan(0.02);
    expect((await call(people.analyst, `POST /experiments/${id}/start`)).status).toBe(403);
    expect((await call(people.marketer, `POST /experiments/${id}/start`)).body).toMatchObject({
      status: 'running',
    });
    const first = await call(
      anonymous,
      `GET /public/marketing/experiments/${id}/variant?visitor=visitor-1`,
    );
    const again = await call(
      anonymous,
      `GET /public/marketing/experiments/${id}/variant?visitor=visitor-1`,
    );
    expect(again.body).toEqual(first.body);
    const expected = assignIndex(subjectHash(id, 'visitor-1'), [30, 70]) ? 'متن تازه' : 'متن اصلی';
    expect(first.body['text']).toBe(expected);
    const click = await call(
      anonymous,
      `GET /public/marketing/links/${ids.link}?visitor=visitor-1`,
    );
    expect(click.status).toBe(302);
    const counted = await view(id);
    const arms = counted['variants'] as Json[];
    expect(arms.reduce((sum, arm) => sum + Number(arm['exposures']), 0)).toBe(1);
    expect(arms.reduce((sum, arm) => sum + Number(arm['conversions']), 0)).toBe(1);
    expect(counted['result']).toBeNull();
    const events = await pool.query(
      "SELECT 1 FROM evnt.outbox WHERE event_type = 'marketing.experiment.started.v1' AND aggregate_id = $1",
      [id],
    );
    expect(events.rows).toHaveLength(1);
  });

  it('shows no result before the sample, then locks the winner', async () => {
    const created = await formExperiment('دکمهٔ فرم');
    const id = String(created.body['id']);
    await call(people.marketer, `POST /experiments/${id}/start`);
    await seedArm(id, 'a', 1000, 100);
    await seedArm(id, 'b', 999, 150);
    expect(await view(id)).toMatchObject({
      status: 'running',
      sample_reached: false,
      result: null,
    });
    const form = await call(anonymous, `GET /public/marketing/forms/${ids.code}?visitor=visitor-x`);
    expect(form.body['experiment']).toMatchObject({ id, cta: expect.any(String) });
    await seedArm(id, 'b', 1, 0);
    await call(anonymous, `GET /public/marketing/forms/${ids.code}?visitor=visitor-y`);
    const stopped = await view(id);
    expect(stopped).toMatchObject({ status: 'stopped', stop_reason: 'sample_reached' });
    expect(stopped['result']).toMatchObject({
      decision: 'winner',
      winner: 'b',
      reason: 'sample_reached',
    });
    const late = await call(anonymous, `GET /public/marketing/forms/${ids.code}?visitor=visitor-z`);
    expect(late.body['experiment']).toMatchObject({ variant: 'b', cta: 'متن تازه' });
    expect((await view(id))['result']).toEqual(stopped['result']);
    expect((await call(people.marketer, `POST /experiments/${id}/stop`)).status).toBe(409);
  });

  it('gives no winner for a small difference and for the maximum duration', async () => {
    const close = await formExperiment('فرق کوچک');
    const closeId = String(close.body['id']);
    await call(people.marketer, `POST /experiments/${closeId}/start`);
    await seedArm(closeId, 'a', 1000, 100);
    await seedArm(closeId, 'b', 1000, 105);
    const stopped = await call(people.marketer, `POST /experiments/${closeId}/stop`);
    expect(stopped.body['result']).toMatchObject({
      decision: 'no_winner',
      reason: 'sample_reached',
    });
    const slow = await formExperiment('مهلت');
    const slowId = String(slow.body['id']);
    await call(people.marketer, `POST /experiments/${slowId}/start`);
    await seedArm(slowId, 'a', 10, 5);
    await pool.query(
      "UPDATE mktg.experiment SET started_at = now() - interval '15 days' WHERE id = $1",
      [slowId],
    );
    expect(await stopDueExperiments(pool)).toBe(1);
    expect(await view(slowId)).toMatchObject({
      status: 'stopped',
      stop_reason: 'max_duration',
      result: { decision: 'no_winner', winner: null, comparisons: [] },
    });
  });

  it('converts a visitor once by a form submission', async () => {
    const created = await formExperiment('ارسال');
    const id = String(created.body['id']);
    await call(people.marketer, `POST /experiments/${id}/start`);
    await call(anonymous, `GET /public/marketing/forms/${ids.code}?visitor=submitter-1`);
    const sent = await call(anonymous, `POST /public/marketing/forms/${ids.code}/submissions`, {
      values: { full_name: 'آزمایش' },
      consent: true,
      visitor: 'submitter-1',
    });
    expect(sent.status).toBe(201);
    const arms = (await view(id))['variants'] as Json[];
    expect(arms.reduce((sum, arm) => sum + Number(arm['conversions']), 0)).toBe(1);
  });

  it('keeps the public routes rate limited', async () => {
    let limited = 0;
    for (let n = 0; n < 65; n += 1) {
      const reply = await call(
        anonymous,
        `GET /public/marketing/experiments/${ids.campaign}/variant`,
      );
      if (reply.status === 429) limited += 1;
    }
    expect(limited).toBeGreaterThan(0);
  });
});
