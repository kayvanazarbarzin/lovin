// @integration — T-522 call transcription, redaction and review (CTI-008, ADR-010 §3–5) on a migrated
// database with the real permission matrix and real SeaweedFS. A sealed 8 kHz recording of an
// allowed queue is opened, sent as 16 kHz mono WAV to the AI gateway's speech to text (a stand-in
// answering text with card, national-ID, phone and e-mail details) and stored with all of them
// redacted, waiting for review; calls of other queues and tenants without the flag are not
// transcribed. Without cti.recording.view the API answers 403, outside the caller's scope 404;
// every read is audited. A person's correction is a new redacted, audited version (stale If-Match
// 412). Retention deletes the transcript with its recording. A used-up budget pauses the job.
import { randomBytes, randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { objectStore, type ObjectStore } from '@lavin/files';
import { isFeatureEnabled, kekFromBytes } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  startSeaweed,
  type StartedSeaweed,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import {
  ctiRoutes,
  purgeExpiredRecordings,
  queueCallTranscripts,
  runCallTranscription,
} from './modules/cti/index.ts';
import {
  fakeTranscribeGateway,
  sealedRecording,
  seedConnection,
  seedTeams,
  setting,
  viewRole,
  type FakeGateway,
} from './test-support/call-transcripts.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const kek = kekFromBytes(randomBytes(32));
const tenants = { on: randomUUID(), off: randomUUID() };
let close: () => Promise<void>;
let pool: pg.Pool;
let store: ObjectStore;
let seaweed: StartedSeaweed;
let gateway: FakeGateway;
let app: Awaited<ReturnType<typeof buildApp>>;
let people: Record<'reviewer' | 'own' | 'operator' | 'supervisor' | 'otherTeam', TestPerson>;
const recordings = { support: '', sales: '', off: '', budget: '' };
type Json = Record<string, unknown>;

const SPOKEN = [
  { start: 0, end: 4.2, text: 'سلام، شماره کارتم ۶۰۳۷-۹۹۷۵-۱۲۳۴-۵۶۷۸ است', confidence: 0.91 },
  { start: 4.2, end: 8, text: 'کد ملی ۰۰۱۲۳۴۵۶۷۸ و موبایل ۰۹۱۲ ۳۴۵', confidence: 0.88 },
  { start: 8, end: 11, text: '۶۷۸۹ و ایمیلم ali@example.ir است، سال ۱۴۰۲', confidence: 0.9 },
];
const transcribed = (segments = SPOKEN) => ({
  status: 200,
  body: { segments, trace_id: randomUUID(), model_version: 'stt-test@1', audio_seconds: 1 },
});
const PII = ['6037', '۶۰۳۷', '0012345678', '۰۰۱۲۳۴۵۶۷۸', '۰۹۱۲', '۶۷۸۹', 'ali@example.ir'];

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  const connections = {
    on: await seedConnection(pool, tenants.on),
    off: await seedConnection(pool, tenants.off),
  };
  await viewRole(pool, 'transcript_reviewer', 'tenant');
  await viewRole(pool, 'transcript_own', 'own');
  const tenantId = tenants.on;
  const person = (key: string) => createPerson(pool, issuer, { tenantId, role: key });
  const teams = await seedTeams(pool, tenantId);
  // The real matrix role: cti.recording.view on its team (M). The agent is in two teams, so a
  // tenant-wide list would see the call twice without DISTINCT.
  const supervisor = (team: string) =>
    createPerson(pool, issuer, {
      tenantId,
      role: 'support_supervisor',
      teams: [team],
    });
  people = {
    reviewer: await person('transcript_reviewer'),
    own: await person('transcript_own'),
    operator: await createPerson(pool, issuer, {
      tenantId,
      role: 'cti_operator',
      teams: [teams.support, teams.night],
    }),
    supervisor: await supervisor(teams.support),
    otherTeam: await supervisor(teams.sales),
  };
  await setting(pool, tenants.on, 'feature.cti.transcription', true);
  await setting(pool, tenants.on, 'cti.transcription_queues', {
    mode: 'queues',
    queues: ['support'],
  });
  const deps = { pool, store, kek };
  const call = { tenant: tenants.on, connection: connections.on, agent: people.operator.id };
  recordings.support = await sealedRecording(deps, { ...call, queue: 'support' });
  recordings.sales = await sealedRecording(deps, { ...call, queue: 'sales' });
  recordings.off = await sealedRecording(deps, {
    tenant: tenants.off,
    connection: connections.off,
    agent: null,
    queue: 'support',
  });
}

beforeAll(async () => {
  const started = await startMigratedDatabase(6);
  pool = started.pool;
  [seaweed, gateway] = await Promise.all([startSeaweed(), fakeTranscribeGateway()]);
  store = objectStore({ ...seaweed, bucket: 'lavin' });
  await store.ensureBucket();
  const issuer = await createTestIssuer();
  await seed(issuer);
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [ctiRoutes({ pool, audit, recordings: { kek, store } })],
  });
  close = async () => {
    await app.close();
    await pool.end();
    await gateway.close();
    await Promise.all([started.database.container.stop(), seaweed.stop()]);
  };
}, 300_000);

afterAll(async () => {
  await close?.();
});

const run = () =>
  runCallTranscription({
    pool,
    store,
    kek,
    gateway: { url: gateway.url, token: async () => 'worker-token' },
  });
const transcriptOf = async (recording: string) =>
  (await pool.query<Json>('SELECT * FROM call.transcript WHERE recording_id = $1', [recording]))
    .rows[0];
async function call(who: TestPerson, url: string, body?: { payload: object; ifMatch: string }) {
  const reply = await app.inject({
    method: body ? 'POST' : 'GET',
    url: `/api/v1${url}`,
    headers: { ...who.headers, ...(body ? { 'if-match': body.ifMatch } : {}) },
    ...(body ? { payload: body.payload } : {}),
  });
  return { status: reply.statusCode, text: reply.body, json: () => reply.json() as Json };
}
const audits = async (action: string, entity: unknown) =>
  (
    await pool.query<{ actor_id: string; changes: Json }>(
      'SELECT actor_id, changes FROM logs.audit_event WHERE action = $1 AND entity_id = $2',
      [action, entity],
    )
  ).rows;

describe('T-522 call transcription', () => {
  it('stores a redacted transcript of an allowed call only, waiting for review', async () => {
    expect(await queueCallTranscripts(pool)).toBe(1);
    expect(await transcriptOf(recordings.sales)).toBeUndefined();
    expect(await transcriptOf(recordings.off)).toBeUndefined();
    gateway.replies.push(transcribed());
    expect(await run()).toBe(true);
    expect(gateway.received).toEqual([{ rate: 16_000, channels: 1, bits: 16 }]);
    const transcript = await transcriptOf(recordings.support);
    expect(transcript).toMatchObject({ status: 'review', current_version: 1, error: null });
    expect(transcript?.['ai']).toMatchObject({ model_version: 'stt-test@1' });
    const { rows } = await pool.query<{ segments: Json[]; redactions: number; origin: string }>(
      'SELECT segments, redactions, origin FROM call.transcript_version WHERE transcript_id = $1',
      [transcript?.['id']],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ origin: 'stt', redactions: 4 });
    const stored = JSON.stringify(rows[0]?.segments);
    for (const detail of PII) expect(stored).not.toContain(detail);
    expect(stored).toContain('سال ۱۴۰۲');
    expect(rows[0]?.segments.map((segment) => segment['text'])).toEqual([
      'سلام، شماره کارتم [#] است',
      'کد ملی [#] و موبایل [#]',
      '[#] و ایمیلم [@] است، سال ۱۴۰۲',
    ]);
    const created = await audits('cti.transcript.created', transcript?.['id']);
    expect(created).toHaveLength(1);
    expect(created[0]?.changes).toEqual({
      version: 1,
      segments: 3,
      redactions: 4,
      trace_id: (transcript?.['ai'] as Json)['trace_id'],
    });
    expect(await run()).toBe(false);
  });

  it('needs cti.recording.view on the call (403 without, 404 out of scope); reads are audited', async () => {
    const id = (await transcriptOf(recordings.support))?.['id'];
    expect((await call(people.operator, `/cti/transcripts/${String(id)}`)).status).toBe(403);
    expect((await call(people.operator, '/cti/transcripts')).status).toBe(403);
    expect((await call(people.own, `/cti/transcripts/${String(id)}`)).status).toBe(404);
    expect((await call(people.own, '/cti/transcripts')).json()['items']).toEqual([]);
    const read = await call(people.reviewer, `/cti/transcripts/${String(id)}`);
    expect(read.status, read.text).toBe(200);
    expect(read.json()).toMatchObject({ status: 'review', origin: 'stt', redactions: 4 });
    const queue = await call(people.reviewer, '/cti/transcripts?status=review');
    expect((queue.json()['items'] as Json[]).map((item) => item['id'])).toEqual([id]);
    const reads = await audits('cti.transcript.read', id);
    expect(reads.map((row) => row.actor_id)).toEqual([people.reviewer.id]);
  });

  it("reaches a team's calls with the supervisor role and no other team's", async () => {
    const id = String((await transcriptOf(recordings.support))?.['id']);
    const read = await call(people.supervisor, `/cti/transcripts/${id}`);
    expect(read.status, read.text).toBe(200);
    const queue = await call(people.supervisor, '/cti/transcripts');
    expect((queue.json()['items'] as Json[]).map((item) => item['id'])).toEqual([id]);
    expect((await call(people.otherTeam, `/cti/transcripts/${id}`)).status).toBe(404);
    expect((await call(people.otherTeam, '/cti/transcripts')).json()['items']).toEqual([]);
  });

  it('keeps a correction as a new redacted, audited version', async () => {
    const id = String((await transcriptOf(recordings.support))?.['id']);
    const segments = [
      { start: 0, end: 4.2, text: 'سلام، شماره کارتم را گفتم' },
      { start: 4.2, end: 11, text: 'شمارهٔ تماس ۰۹۱۲۳۴۵۶۷۸۹ است' },
    ];
    const stale = await call(people.reviewer, `/cti/transcripts/${id}/versions`, {
      payload: { segments },
      ifMatch: '"7"',
    });
    expect(stale.status).toBe(412);
    const saved = await call(people.reviewer, `/cti/transcripts/${id}/versions`, {
      payload: { segments },
      ifMatch: '"2"',
    });
    expect(saved.status, saved.text).toBe(201);
    expect(saved.json()).toMatchObject({
      status: 'reviewed',
      current_version: 2,
      origin: 'person',
    });
    expect((saved.json()['segments'] as Json[])[1]?.['text']).toBe('شمارهٔ تماس [#] است');
    const reviews = await audits('cti.transcript.review', id);
    expect(reviews).toEqual([
      { actor_id: people.reviewer.id, changes: { version: 2, redactions: 1 } },
    ]);
    const versions = await pool.query(
      'SELECT number, origin FROM call.transcript_version WHERE transcript_id = $1 ORDER BY number',
      [id],
    );
    expect(versions.rows).toEqual([
      { number: 1, origin: 'stt' },
      { number: 2, origin: 'person' },
    ]);
  });

  it('pauses a job for an hour when the speech-to-text budget is used up', async () => {
    recordings.budget = await sealedRecording(
      { pool, store, kek },
      {
        tenant: tenants.on,
        connection: await connectionOf(tenants.on),
        agent: null,
        queue: 'support',
      },
    );
    expect(await queueCallTranscripts(pool)).toBe(1);
    gateway.replies.push({ status: 429, body: { code: 'STT_BUDGET_EXCEEDED' } });
    expect(await run()).toBe(true);
    const paused = await pool.query<{ status: string; attempts: number; waits: boolean }>(
      `SELECT status, attempts, lease_until > now() + interval '50 minutes' AS waits
         FROM call.transcript WHERE recording_id = $1`,
      [recordings.budget],
    );
    expect(paused.rows[0]).toEqual({ status: 'queued', attempts: 0, waits: true });
    expect(await run()).toBe(false);
  });

  it('retention deletes the transcript with its recording', async () => {
    const id = String((await transcriptOf(recordings.support))?.['id']);
    await pool.query(
      "UPDATE call.recording SET retain_until = now() - interval '1 minute' WHERE id = $1",
      [recordings.support],
    );
    await purgeExpiredRecordings({ pool, store });
    expect(await transcriptOf(recordings.support)).toMatchObject({ status: 'deleted' });
    const left = await pool.query(
      'SELECT 1 FROM call.transcript_version WHERE transcript_id = $1',
      [id],
    );
    expect(left.rowCount).toBe(0);
    expect((await call(people.reviewer, `/cti/transcripts/${id}`)).status).toBe(404);
    const deleted = await audits('cti.recording.deleted', recordings.support);
    expect(deleted[0]?.changes).toMatchObject({ transcript_deleted: true });
  });
});

async function connectionOf(tenant: string) {
  const { rows } = await pool.query<{ id: string }>(
    'SELECT id FROM call.pbx_connection WHERE tenant_id = $1',
    [tenant],
  );
  return rows[0]?.id ?? '';
}
