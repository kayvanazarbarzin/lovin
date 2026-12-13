// @integration — T-522 call transcription queue (CTI-008, ADR-010 §3) on a migrated database with
// real SeaweedFS and a stand-in AI gateway. When the service refuses (budget used up, not
// configured) the call and the tenant's other waiting calls wait without spending an attempt; a
// failing service gets one more try ten minutes later, then the call fails; a recording the service
// cannot take fails at once. The review queue pages by (created_at, id), so calls queued in one
// statement (one timestamp) are each listed once; a made-up cursor is a 400.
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
import { ctiRoutes, queueCallTranscripts, runCallTranscription } from './modules/cti/index.ts';
import {
  fakeTranscribeGateway,
  sealedRecording,
  seedConnection,
  setting,
  viewRole,
  type FakeGateway,
} from './test-support/call-transcripts.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const kek = kekFromBytes(randomBytes(32));
const tenant = randomUUID();
let close: () => Promise<void>;
let pool: pg.Pool;
let store: ObjectStore;
let seaweed: StartedSeaweed;
let gateway: FakeGateway;
let app: Awaited<ReturnType<typeof buildApp>>;
let reviewer: TestPerson;
let connection: string;

const record = () =>
  sealedRecording({ pool, store, kek }, { tenant, connection, agent: null, queue: 'support' });

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  pool = started.pool;
  [seaweed, gateway] = await Promise.all([startSeaweed(), fakeTranscribeGateway()]);
  store = objectStore({ ...seaweed, bucket: 'lavin' });
  await store.ensureBucket();
  const issuer = await createTestIssuer();
  connection = await seedConnection(pool, tenant);
  await viewRole(pool, 'transcript_reviewer', 'tenant');
  reviewer = await createPerson(pool, issuer, { tenantId: tenant, role: 'transcript_reviewer' });
  await setting(pool, tenant, 'feature.cti.transcription', true);
  // The object store's first write takes seconds; the tests' own budget is five.
  await record();
  await record();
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
interface Job {
  recording_id: string;
  status: string;
  attempts: number;
  error: string | null;
  /** Minutes until the job may be claimed again, rounded. */
  waits: number | null;
}
async function jobs() {
  const { rows } = await pool.query<Job>(
    `SELECT recording_id, status, attempts, error,
            round(extract(epoch FROM lease_until - now()) / 60)::int AS waits
       FROM call.transcript ORDER BY recording_id`,
  );
  return rows;
}
const due = () =>
  pool.query("UPDATE call.transcript SET lease_until = now() - interval '1 second'");
const refuse = (status: number, code: string) => gateway.replies.push({ status, body: { code } });

describe('T-522 call transcription queue', () => {
  it("pauses the tenant's waiting calls when the service refuses, spending no attempt", async () => {
    expect(await queueCallTranscripts(pool)).toBe(2);
    refuse(503, 'PROVIDER_NOT_CONFIGURED');
    expect(await run()).toBe(true);
    for (const job of await jobs())
      expect(job).toMatchObject({ status: 'queued', attempts: 0, error: null, waits: 15 });
    expect(await run()).toBe(false);
    await due();
    refuse(429, 'STT_BUDGET_EXCEEDED');
    expect(await run()).toBe(true);
    for (const job of await jobs()) expect(job).toMatchObject({ attempts: 0, waits: 60 });
    expect(await run()).toBe(false);
    expect(gateway.received).toHaveLength(2);
  });

  it('retries a failing service once after ten minutes; an unusable recording fails at once', async () => {
    await due();
    refuse(502, 'UPSTREAM_FAILED');
    expect(await run()).toBe(true);
    const retried = (await jobs()).find((job) => job.attempts === 1);
    expect(retried).toMatchObject({ status: 'queued', error: null, waits: 10 });
    refuse(415, 'STT_UNSUPPORTED_AUDIO');
    expect(await run()).toBe(true);
    const other = (await jobs()).find((job) => job.recording_id !== retried?.recording_id);
    expect(other).toMatchObject({ status: 'failed', attempts: 1, error: 'STT_UNSUPPORTED_AUDIO' });
    expect(await run()).toBe(false);
    await due();
    refuse(502, 'UPSTREAM_FAILED');
    expect(await run()).toBe(true);
    const failed = (await jobs()).find((job) => job.recording_id === retried?.recording_id);
    expect(failed).toMatchObject({ status: 'failed', attempts: 2, error: 'UPSTREAM_FAILED' });
    expect(await run()).toBe(false);
  });

  it('pages through calls queued at the same instant, each once', async () => {
    await record();
    expect(await queueCallTranscripts(pool)).toBe(1);
    await pool.query(
      "UPDATE call.transcript SET created_at = '2026-12-01T10:00:00.123456Z' WHERE tenant_id = $1",
      [tenant],
    );
    const seen: string[] = [];
    let cursor: string | null = '';
    for (let page = 0; cursor !== null && page < 5; page += 1) {
      const query: string = cursor ? `&cursor=${cursor}` : '';
      const reply = await app.inject({
        url: `/api/v1/cti/transcripts?limit=1${query}`,
        headers: reviewer.headers,
      });
      expect(reply.statusCode, reply.body).toBe(200);
      const body = reply.json<{ items: { id: string }[]; next_cursor: string | null }>();
      seen.push(...body.items.map((item) => item.id));
      cursor = body.next_cursor;
    }
    expect(cursor).toBeNull();
    const all = await pool.query<{ id: string }>('SELECT id FROM call.transcript ORDER BY id DESC');
    expect(seen).toEqual(all.rows.map((row) => row.id));
    const forged = Buffer.from('yesterday|not-an-id').toString('base64url');
    for (const bad of ['not*base64', forged]) {
      const reply = await app.inject({
        url: `/api/v1/cti/transcripts?cursor=${bad}`,
        headers: reviewer.headers,
      });
      expect(reply.statusCode).toBe(400);
    }
  });
});
