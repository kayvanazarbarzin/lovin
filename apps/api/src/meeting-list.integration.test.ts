// @integration — T-574 meetings list on real Corteza and PostgreSQL: the meetings a caller may join
// (their team's, or ones they are invited to by name), upcoming = still joinable (until 30 minutes
// after the end) earliest first, past latest first; one deal's only; cursor pages; 400 on a bad
// cursor or a lone related_type; 403 without `meeting.room.join`.
import { randomBytes } from 'node:crypto';
import { kekFromBytes, PIPELINES_KEY } from '@lavin/settings';
import { createPerson, disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { jitsiMinter, meetingRoutes } from './modules/meetings/index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const kek = kekFromBytes(randomBytes(32));
const jitsi = { publicUrl: 'http://localhost:8000/', appId: 'lavin', domain: 'meet.jitsi' };
const api = await startCrmApi((deps) => [
  meetingRoutes({ ...deps, minter: jitsiMinter({ pool: deps.pool, kek, config: jitsi }) }),
]);
const { call, people, pool, tenant, issuer } = api;
afterAll(() => api.stop(), 120_000);

const MINUTE = 60_000;
const sales = people.managerA;

async function publishPipeline() {
  const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
  const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
  const path = '/admin/settings/' + PIPELINES_KEY;
  const stages = [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
  ];
  const pipeline = { key: 'b2b', name: 'فروش', stages, transitions: { new: ['won'] } };
  const proposed = await call(
    operator,
    `PUT ${path}`,
    { value: { pipelines: [pipeline] } },
    { 'if-match': '0' },
  );
  expect(proposed.status).toBe(202);
  const version = Number(proposed.body['version']);
  expect((await call(approver, `POST ${path}/approve`, { version })).status).toBe(200);
}

async function deal(title: string) {
  const created = await call(sales, 'POST /deals', { title, pipeline_key: 'b2b' });
  expect(created.status).toBe(201);
  return String(created.body['id']);
}

await publishPipeline();
const [dealOne, dealTwo] = [await deal('قرارداد یک'), await deal('قرارداد دو')];

/** A meeting of `minutes` length starting `fromNow` minutes from now (negative = in the past). */
async function meeting(input: { title: string; dealId: string; fromNow: number; invite?: string }) {
  const startsAt = Date.now() + input.fromNow * MINUTE;
  const created = await call(sales, 'POST /meetings', {
    title: input.title,
    related_type: 'deal',
    related_id: input.dealId,
    starts_at: new Date(startsAt).toISOString(),
    ends_at: new Date(startsAt + 60 * MINUTE).toISOString(),
    invitees: input.invite ? [{ user_id: input.invite }] : [],
  });
  expect(created.status).toBe(201);
  return String(created.body['id']);
}

const later = await meeting({ title: 'دو روز بعد', dealId: dealOne, fromNow: 2880 });
const soon = await meeting({ title: 'یک ساعت بعد', dealId: dealTwo, fromNow: 60 });
const running = await meeting({ title: 'تازه تمام شده', dealId: dealOne, fromNow: -70 });
const invited = await meeting({
  title: 'با تیم ب',
  dealId: dealOne,
  fromNow: 120,
  invite: people.managerB.id,
});
const ended = await meeting({ title: 'دیروز', dealId: dealOne, fromNow: -1440 });
const older = await meeting({ title: 'سه روز پیش', dealId: dealTwo, fromNow: -4320 });

const ids = (body: Json) => (body['items'] as Json[]).map((item) => item['id']);

describe('meetings list (T-574)', () => {
  it('lists upcoming earliest first and past latest first, in scope or invited', async () => {
    const upcoming = await call(sales, 'GET /meetings');
    expect(upcoming.status).toBe(200);
    expect(ids(upcoming.body)).toEqual([running, soon, invited, later]);
    expect((upcoming.body['items'] as Json[])[1]).toEqual({
      id: soon,
      title: 'یک ساعت بعد',
      related_type: 'deal',
      related_id: dealTwo,
      contact_id: null,
      starts_at: expect.any(String),
      ends_at: expect.any(String),
    });
    const past = await call(sales, 'GET /meetings?when=past');
    expect(ids(past.body)).toEqual([ended, older]);
    expect(ids((await call(people.agentA, 'GET /meetings')).body)).toEqual([
      running,
      soon,
      invited,
      later,
    ]);
    // Another team sees only the meeting it is invited to.
    const other = await call(people.managerB, 'GET /meetings');
    expect(ids(other.body)).toEqual([invited]);
    expect(ids((await call(people.managerB, 'GET /meetings?when=past')).body)).toEqual([]);
  });

  it('filters by deal and pages by cursor without repeats', async () => {
    const one = await call(sales, `GET /meetings?related_type=deal&related_id=${dealOne}`);
    expect(ids(one.body)).toEqual([running, invited, later]);
    const first = await call(sales, 'GET /meetings?limit=2');
    expect(ids(first.body)).toEqual([running, soon]);
    const cursor = String(first.body['next_cursor']);
    const second = await call(sales, `GET /meetings?limit=2&cursor=${cursor}`);
    expect(ids(second.body)).toEqual([invited, later]);
    expect(second.body['next_cursor']).toBeNull();
    const pastFirst = await call(sales, 'GET /meetings?when=past&limit=1');
    const pastCursor = String(pastFirst.body['next_cursor']);
    const pastSecond = await call(sales, `GET /meetings?when=past&limit=1&cursor=${pastCursor}`);
    expect(ids(pastSecond.body)).toEqual([older]);
  });

  it('refuses a bad cursor, a lone related_type and a caller without the permission', async () => {
    expect((await call(sales, 'GET /meetings?cursor=bm9wZQ')).status).toBe(400);
    expect((await call(sales, 'GET /meetings?related_type=deal')).status).toBe(400);
    expect((await call(sales, 'GET /meetings?when=soon')).status).toBe(400);
    const nobody = await createPerson(pool, issuer, { tenantId: tenant, role: 'viewer' });
    await pool.query('DELETE FROM auth.role_binding WHERE principal_id = $1', [nobody.id]);
    expect((await call(nobody, 'GET /meetings')).status).toBe(403);
  });
});
