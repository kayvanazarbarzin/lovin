// @integration — T-124 meetings on real Corteza and PostgreSQL: a meeting created from a deal shows on
// the deal contact's timeline; room tokens (HS256, the Jitsi app secret from conf.secret_ref) open
// only that meeting's room and expire; a user without `meeting.room.join` gets 403, another team 404.
// T-526 room policy: the organiser and chosen invitees get the moderator role, everyone else is a
// member; invited customers wait in the lobby; `meet.*` settings cap the length per meeting type —
// all only while `feature.meetings.room_policy` is on. T-543: only a moderator holding
// `meeting.room.record` over the meeting gets `context.features.recording: true` (prosody's
// filter_iq_jibri refuses a recording start without it), and only while
// `feature.meetings.recording` is on; every other token says false.
import { randomBytes, randomUUID } from 'node:crypto';
import {
  GUEST_LOBBY_KEY,
  kekFromBytes,
  MAX_MINUTES_CUSTOMER_KEY,
  PIPELINES_KEY,
  storeSecret,
} from '@lavin/settings';
import { createPerson, disableRyukOnWindows } from '@lavin/test-kit';
import { decodeJwt, jwtVerify } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JITSI_SECRET, jitsiMinter, meetingRoutes } from './modules/meetings/index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const kek = kekFromBytes(randomBytes(32));
const SECRET = randomBytes(32).toString('base64url');
const jitsi = { publicUrl: 'http://localhost:8000/', appId: 'lavin', domain: 'meet.jitsi' };
const api = await startCrmApi((deps) => [
  meetingRoutes({ ...deps, minter: jitsiMinter({ pool: deps.pool, kek, config: jitsi }) }),
]);
const { call, people, pool, tenant, issuer, denied } = api;
await storeSecret(pool, kek, { tenantId: tenant, name: JITSI_SECRET }, SECRET);
afterAll(() => api.stop(), 120_000);

const HOUR = 3_600_000;
const sales = people.managerA;

async function publishPipeline() {
  const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
  const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
  const path = '/admin/settings/' + PIPELINES_KEY;
  const stages = [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
    { id: 'lost', name: 'ناموفق', probability: 0, outcome: 'lost' },
  ];
  const pipeline = { key: 'b2b', name: 'فروش', stages, transitions: { new: ['won', 'lost'] } };
  const value = { pipelines: [pipeline] };
  const proposed = await call(operator, `PUT ${path}`, { value }, { 'if-match': '0' });
  expect(proposed.status).toBe(202);
  const version = Number(proposed.body['version']);
  expect((await call(approver, `POST ${path}/approve`, { version })).status).toBe(200);
}

async function dealWithContact() {
  const contact = await call(sales, 'POST /contacts', { name: 'سارا احمدی' });
  expect(contact.status).toBe(201);
  const contactId = String(contact.body['id']);
  const deal = await call(sales, 'POST /deals', {
    title: 'قرارداد پشتیبانی',
    pipeline_key: 'b2b',
    contact_id: contactId,
  });
  expect(deal.status).toBe(201);
  return { contactId, dealId: String(deal.body['id']) };
}

await publishPipeline();
const { contactId, dealId } = await dealWithContact();

function meetingBody(offsetHours: number, title = 'جلسه معرفی') {
  return {
    title,
    related_type: 'deal',
    related_id: dealId,
    starts_at: new Date(Date.now() + offsetHours * HOUR).toISOString(),
    ends_at: new Date(Date.now() + (offsetHours + 1) * HOUR).toISOString(),
    invitees: [{ user_id: people.agentA.id }, { name: 'سارا احمدی', email: 'sara@example.test' }],
  };
}

async function createMeeting(offsetHours = 1, title?: string) {
  const created = await call(sales, 'POST /meetings', meetingBody(offsetHours, title));
  expect(created.status).toBe(201);
  const id = String(created.body['id']);
  const { rows } = await pool.query<{ room_name: string }>(
    'SELECT room_name FROM meet.meeting WHERE id = $1',
    [id],
  );
  const invitees = created.body['invitees'] as Json[];
  const customer = invitees.find((invitee) => invitee['kind'] === 'customer');
  return {
    id,
    room: rows[0]?.room_name ?? '',
    body: created.body,
    customerId: String(customer?.['id']),
  };
}

const verify = (token: string, currentDate?: Date) =>
  jwtVerify(token, new TextEncoder().encode(SECRET), {
    issuer: 'lavin',
    audience: 'jitsi',
    subject: 'meet.jitsi',
    algorithms: ['HS256'],
    ...(currentDate ? { currentDate } : {}),
  });

describe('meetings (T-124)', () => {
  it('a deal meeting is in the contact timeline; another team gets 404', async () => {
    const meeting = await createMeeting(1, 'جلسه تایم‌لاین');
    expect(meeting.body).toMatchObject({
      related_type: 'deal',
      related_id: dealId,
      contact_id: contactId,
    });
    const timeline = await call(sales, `GET /contacts/${contactId}/timeline?types=meeting`);
    expect(timeline.status).toBe(200);
    expect(timeline.body['items']).toEqual([
      expect.objectContaining({ type: 'meeting', id: meeting.id, summary: 'جلسه تایم‌لاین' }),
    ]);
    const events = await pool.query(
      "SELECT 1 FROM evnt.outbox WHERE event_type = 'meeting.created.v1' AND aggregate_id = $1",
      [meeting.id],
    );
    expect(events.rowCount).toBe(1);
    expect((await call(people.managerB, `GET /meetings/${meeting.id}`)).status).toBe(404);
    expect((await call(people.managerB, `POST /meetings/${meeting.id}/token`)).status).toBe(404);
    expect((await call(people.managerB, 'POST /meetings', meetingBody(1))).status).toBe(404);
    expect(await denied(people.managerB, 'meeting.room.join')).toBe(2);
    const unknown = { ...meetingBody(1), invitees: [{ user_id: randomUUID() }] };
    expect((await call(sales, 'POST /meetings', unknown)).status).toBe(422);
  });

  it('user tokens open only the meeting room; creator moderates; no permission → 403', async () => {
    const meeting = await createMeeting();
    const own = await call(people.agentA, `POST /meetings/${meeting.id}/token`);
    expect(own.status).toBe(200);
    const startsAt = new Date(String(meeting.body['starts_at']));
    // Not valid an hour ahead of the start (nbf = start − 15 min), valid at the start.
    await expect(verify(String(own.body['token']))).rejects.toThrow(/nbf/u);
    const { payload } = await verify(String(own.body['token']), startsAt);
    expect(payload).toMatchObject({
      room: meeting.room,
      context: { user: { id: people.agentA.id, moderator: false } },
    });
    expect(String(own.body['url'])).toBe(
      `http://localhost:8000/${meeting.room}?jwt=${String(own.body['token'])}`,
    );
    const creator = await call(sales, `POST /meetings/${meeting.id}/token`);
    expect(decodeJwt(String(creator.body['token']))['context']).toMatchObject({
      user: { id: sales.id, moderator: true },
    });
    const nobody = await createPerson(pool, issuer, { tenantId: tenant, role: 'viewer' });
    await pool.query('DELETE FROM auth.role_binding WHERE principal_id = $1', [nobody.id]);
    expect((await call(nobody, `POST /meetings/${meeting.id}/token`)).status).toBe(403);
  });

  it('an invited customer’s link works only for that room and expires', async () => {
    const meeting = await createMeeting(2);
    const other = await createMeeting(3);
    const link = await call(
      sales,
      `POST /meetings/${meeting.id}/invitees/${meeting.customerId}/link`,
    );
    expect(link.status).toBe(200);
    const token = String(link.body['token']);
    const { payload } = await verify(token, new Date(String(meeting.body['starts_at'])));
    expect(payload['room']).toBe(meeting.room);
    expect(payload['room']).not.toBe(other.room);
    expect(payload).toMatchObject({
      context: { user: { id: meeting.customerId, name: 'سارا احمدی', moderator: false } },
    });
    const endsAt = Date.parse(String(meeting.body['ends_at']));
    expect(Number(payload.exp) * 1000).toBe(Math.floor((endsAt + HOUR / 2) / 1000) * 1000);
    expect(link.body['expires_at']).toBe(new Date(endsAt + HOUR / 2).toISOString());
    await expect(verify(token, new Date(endsAt + HOUR))).rejects.toThrow(/exp/u);
    // A user invitee is not a customer, and another team cannot issue links.
    const user = (meeting.body['invitees'] as Json[]).find((row) => row['kind'] === 'user');
    const userLink = `POST /meetings/${meeting.id}/invitees/${String(user?.['id'])}/link`;
    expect((await call(sales, userLink)).status).toBe(404);
    const foreign = `POST /meetings/${meeting.id}/invitees/${meeting.customerId}/link`;
    expect((await call(people.managerB, foreign)).status).toBe(404);
  });

  it('a meeting that has ended gives no new tokens', async () => {
    const past = await createMeeting(-3);
    expect((await call(sales, `POST /meetings/${past.id}/token`)).status).toBe(409);
    const link = `POST /meetings/${past.id}/invitees/${past.customerId}/link`;
    expect((await call(sales, link)).status).toBe(409);
  });
});

const userOf = (token: string) =>
  (decodeJwt(token)['context'] as { user: Record<string, unknown> }).user;

async function tokenOf(person: (typeof people)[keyof typeof people], meetingId: string) {
  const reply = await call(person, `POST /meetings/${meetingId}/token`);
  expect(reply.status).toBe(200);
  return userOf(String(reply.body['token']));
}

async function setPolicy(key: string, value: unknown, version: number) {
  const admin = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
  const path = `PUT /admin/settings/${key}`;
  expect((await call(admin, path, { value }, { 'if-match': String(version) })).status).toBe(200);
}

describe('room policy (T-526)', () => {
  it('keeps the T-124 behaviour while feature.meetings.room_policy is off', async () => {
    const long = { ...meetingBody(9), ends_at: new Date(Date.now() + 16 * HOUR).toISOString() };
    long.invitees = [
      { user_id: people.agentA.id, moderator: true },
      long.invitees[1],
    ] as typeof long.invitees;
    const created = await call(sales, 'POST /meetings', long);
    expect(created.status).toBe(201);
    expect(created.body['guest_lobby']).toBe(false);
    expect((created.body['invitees'] as Json[]).map((row) => row['moderator'])).toEqual([
      false,
      false,
    ]);
    const token = await tokenOf(people.agentA, String(created.body['id']));
    expect(token).toMatchObject({ moderator: false, affiliation: 'member' });
  });

  describe('with the flag on', () => {
    beforeAll(() => setPolicy('feature.meetings.room_policy', true, 0));

    it('organiser and chosen invitees moderate; others are members; customers wait in the lobby', async () => {
      const body = meetingBody(1, 'جلسه با مدیر دوم');
      body.invitees = [
        { user_id: people.agentA.id, moderator: true },
        { user_id: people.outsider.id },
        { name: 'سارا احمدی', email: 'sara@example.test' },
      ] as typeof body.invitees;
      const created = await call(sales, 'POST /meetings', body);
      expect(created.status).toBe(201);
      expect(created.body['guest_lobby']).toBe(true);
      const id = String(created.body['id']);
      const rows = created.body['invitees'] as Json[];
      // Invitees of one meeting share created_at, so the list order is not the input order.
      const moderators = rows.filter((row) => row['moderator']).map((row) => row['user_id']);
      expect(rows).toHaveLength(3);
      expect(moderators).toEqual([people.agentA.id]);
      expect(await tokenOf(sales, id)).toMatchObject({ moderator: true, affiliation: 'owner' });
      expect(await tokenOf(people.agentA, id)).toMatchObject({
        moderator: true,
        affiliation: 'owner',
      });
      const member = await tokenOf(people.outsider, id);
      expect(member).toMatchObject({ moderator: false, affiliation: 'member' });
      expect(member).not.toHaveProperty('lobby');
      const customer = rows.find((row) => row['kind'] === 'customer');
      const link = await call(
        sales,
        `POST /meetings/${id}/invitees/${String(customer?.['id'])}/link`,
      );
      expect(userOf(String(link.body['token']))).toMatchObject({
        moderator: false,
        affiliation: 'member',
        lobby: true,
      });
      const customerModerator = { name: 'مهمان', moderator: true };
      const refused = await call(sales, 'POST /meetings', {
        ...body,
        invitees: [customerModerator],
      });
      expect(refused.status).toBe(400);
    });

    it('caps the length per meeting type and follows the guest lobby setting', async () => {
      const long = { ...meetingBody(5), ends_at: new Date(Date.now() + 8 * HOUR).toISOString() };
      const refused = await call(sales, 'POST /meetings', long);
      expect(refused.status).toBe(422);
      expect(refused.body['code']).toBe('MEETING_TOO_LONG');
      const internal = await call(sales, 'POST /meetings', { ...long, invitees: [] });
      expect(internal.status).toBe(201);
      expect(internal.body['guest_lobby']).toBe(false);
      await setPolicy(MAX_MINUTES_CUSTOMER_KEY, 240, 0);
      await setPolicy(GUEST_LOBBY_KEY, false, 0);
      const allowed = await call(sales, 'POST /meetings', long);
      expect(allowed.status).toBe(201);
      expect(allowed.body['guest_lobby']).toBe(false);
      const customer = (allowed.body['invitees'] as Json[]).find(
        (row) => row['kind'] === 'customer',
      );
      const link = `POST /meetings/${String(allowed.body['id'])}/invitees/${String(customer?.['id'])}/link`;
      expect(userOf(String((await call(sales, link)).body['token']))).not.toHaveProperty('lobby');
    });
  });
});

const featuresOf = (token: string) =>
  (decodeJwt(token)['context'] as { features: Record<string, unknown> }).features;

async function featuresFor(person: (typeof people)[keyof typeof people], meetingId: string) {
  const reply = await call(person, `POST /meetings/${meetingId}/token`);
  expect(reply.status).toBe(200);
  return featuresOf(String(reply.body['token']));
}

describe('recording (T-543)', () => {
  const off = { recording: false, livestreaming: false };

  async function meetingWithModerator() {
    const body = meetingBody(1, 'جلسهٔ ضبط‌شدنی');
    body.invitees = [
      { user_id: people.agentA.id, moderator: true },
      { user_id: people.outsider.id },
      { name: 'سارا احمدی' },
    ] as typeof body.invitees;
    const created = await call(sales, 'POST /meetings', body);
    expect(created.status).toBe(201);
    const customer = (created.body['invitees'] as Json[]).find((row) => row['kind'] === 'customer');
    return { id: String(created.body['id']), customerId: String(customer?.['id']) };
  }

  it('no token may record while feature.meetings.recording is off', async () => {
    const meeting = await meetingWithModerator();
    expect(await featuresFor(sales, meeting.id)).toEqual(off);
  });

  it('only a moderator with meeting.room.record gets the recording feature', async () => {
    // feature.meetings.room_policy is still on from the room policy tests: invitees can moderate.
    await setPolicy('feature.meetings.recording', true, 0);
    const meeting = await meetingWithModerator();
    // The organiser (sales_manager: meeting.room.record on the team) may record.
    expect(await featuresFor(sales, meeting.id)).toEqual({ recording: true, livestreaming: false });
    // A chosen moderator without meeting.room.record (sales_agent) and a member may not.
    expect(await tokenOf(people.agentA, meeting.id)).toMatchObject({ moderator: true });
    expect(await featuresFor(people.agentA, meeting.id)).toEqual(off);
    expect(await featuresFor(people.outsider, meeting.id)).toEqual(off);
    const link = await call(
      sales,
      `POST /meetings/${meeting.id}/invitees/${meeting.customerId}/link`,
    );
    expect(featuresOf(String(link.body['token']))).toEqual(off);
  });
});
