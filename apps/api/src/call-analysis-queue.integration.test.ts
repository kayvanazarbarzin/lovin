// @integration — T-523 call analysis queue (CTI-008, AI-009) on a migrated database with a stand-in
// AI gateway, no model. A refusal that is not about the call (no active prompt, the flag turned off)
// pauses the tenant's waiting analyses without spending an attempt and leaves other tenants alone; a
// failing gateway pauses them too but spends the call's attempt, so a call the model keeps failing on
// fails after twelve tries while the others keep their place in line; an invalid answer gets one
// more try; an empty, expired or abandoned transcript fails at once; a newer transcript version
// clears the old labels and keeps a person's decision.
import { randomUUID } from 'node:crypto';
import { disableRyukOnWindows } from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { queueCallAnalyses, runCallAnalysis } from './modules/cti/index.ts';
import { fakeChatGateway, transcribedCall, type FakeChat } from './test-support/call-analysis.ts';
import { seedConnection, setting } from './test-support/call-transcripts.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const FEATURE = 'feature.cti.call_analysis';
const answer = (summary: string) =>
  JSON.stringify({ summary, sentiment: 'negative', complaint: true });
const tenants = { a: randomUUID(), b: randomUUID() };
const connections = { a: '', b: '' };
let person = '';
let pool: pg.Pool;
let chat: FakeChat;
let close: () => Promise<void>;

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  pool = started.pool;
  chat = await fakeChatGateway();
  for (const key of ['a', 'b'] as const) {
    connections[key] = await seedConnection(pool, tenants[key]);
    await setting(pool, tenants[key], FEATURE, true);
  }
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'sara', 'سارا', 'local') RETURNING id`,
    [tenants.a, randomUUID()],
  );
  person = rows[0]?.id ?? '';
  close = async () => {
    await pool.end();
    await chat.close();
    await started.database.container.stop();
  };
}, 300_000);

afterAll(async () => {
  await close?.();
});

// Each test starts from an empty queue: earlier transcripts are gone, their analyses removed.
beforeEach(async () => {
  chat.replies.length = 0;
  await pool.query('DELETE FROM call.analysis');
  await pool.query(
    `UPDATE call.transcript SET status = 'deleted', deleted_at = now()
      WHERE status IN ('review', 'reviewed')`,
  );
});

const transcript = async (key: 'a' | 'b', lines = ['اپراتور: سلام.', 'مشتری: سفارشم نرسید.']) =>
  (
    await transcribedCall(pool, {
      tenant: tenants[key],
      connection: connections[key],
      agent: null,
      lines,
    })
  ).transcript;
const run = () => runCallAnalysis({ pool, gateway: chat.gateway });
/** Time passes: every waiting analysis is due. */
const due = () =>
  pool.query(
    "UPDATE call.analysis SET lease_until = now() - interval '1 second' WHERE status = 'queued'",
  );

/** Claim order: the first transcript has waited longest. */
async function lineUp(...transcripts: string[]) {
  for (const [index, id] of transcripts.entries())
    await pool.query(
      'UPDATE call.analysis SET updated_at = now() - make_interval(mins => $2) WHERE transcript_id = $1',
      [id, 60 - index],
    );
}

interface Row {
  status: string;
  attempts: number;
  error: string | null;
  paused: boolean;
  summary: string | null;
  sentiment: string | null;
  complaint: boolean | null;
  ai: object | null;
  decision: string | null;
  transcript_version: number;
}

async function row(transcriptId: string) {
  const { rows } = await pool.query<Row>(
    `SELECT status, attempts, error, coalesce(lease_until > now(), false) AS paused, summary,
            sentiment, complaint, ai, decision, transcript_version
       FROM call.analysis WHERE transcript_id = $1`,
    [transcriptId],
  );
  return rows[0];
}

describe('T-523 call analysis queue', () => {
  it('pauses only the refused tenant and spends no attempt while no prompt is active', async () => {
    const [a1, a2, b1] = [await transcript('a'), await transcript('a'), await transcript('b')];
    expect(await queueCallAnalyses(pool)).toBe(3);
    await lineUp(a1, a2, b1);
    const before = chat.calls();
    chat.replies.push({ status: 404, code: 'PROMPT_NOT_ACTIVE' });
    expect(await run()).toBe(true);
    expect(await row(a1)).toMatchObject({ status: 'queued', attempts: 0, paused: true });
    expect(await row(a2)).toMatchObject({ status: 'queued', attempts: 0, paused: true });
    expect(await row(b1)).toMatchObject({ status: 'queued', paused: false });
    chat.replies.push({ answer: answer('سفارش دیر رسید.') });
    expect(await run()).toBe(true);
    expect(await row(b1)).toMatchObject({ status: 'done', complaint: true });
    expect(await run()).toBe(false);
    expect(chat.calls() - before).toBe(2);
  });

  it('fails a call the gateway keeps failing on after twelve tries, without starving the others', async () => {
    const [poison, other] = [await transcript('a'), await transcript('a')];
    await queueCallAnalyses(pool);
    await lineUp(poison, other);
    expect(await run()).toBe(true); // no reply queued: 502 UPSTREAM_FAILED
    expect(await row(poison)).toMatchObject({ status: 'queued', attempts: 1, paused: true });
    expect(await row(other)).toMatchObject({ status: 'queued', attempts: 0, paused: true });
    await due();
    chat.replies.push({ answer: answer('صورتحساب دو بار آمد.') });
    expect(await run()).toBe(true);
    expect(await row(other)).toMatchObject({ status: 'done' });
    for (let attempt = 2; attempt <= 12; attempt += 1) {
      await due();
      expect(await run()).toBe(true);
    }
    expect(await row(poison)).toMatchObject({
      status: 'failed',
      attempts: 12,
      error: 'AI_GATEWAY_FAILED',
    });
    expect(await run()).toBe(false);
  });

  it('retries an invalid answer once; an empty, expired or abandoned transcript fails at once', async () => {
    const invalid = await transcript('a');
    const empty = await transcript('a', []);
    const expired = await transcript('a');
    await pool.query(
      `UPDATE call.recording SET retain_until = now() - interval '1 day'
        WHERE id = (SELECT recording_id FROM call.transcript WHERE id = $1)`,
      [expired],
    );
    await queueCallAnalyses(pool);
    await lineUp(invalid, empty, expired);
    const before = chat.calls();
    chat.replies.push({ answer: 'not json' }, { answer: 'still not json' });
    for (let index = 0; index < 3; index += 1) await run();
    expect(await row(invalid)).toMatchObject({ status: 'queued', attempts: 1, paused: true });
    expect(await row(empty)).toMatchObject({ status: 'failed', error: 'TRANSCRIPT_EMPTY' });
    expect(await row(expired)).toMatchObject({ status: 'failed', error: 'TRANSCRIPT_GONE' });
    await due();
    await run();
    expect(await row(invalid)).toMatchObject({ status: 'failed', error: 'AI_ANSWER_INVALID' });
    expect(chat.calls() - before).toBe(2);
    const abandoned = await transcript('a');
    await queueCallAnalyses(pool);
    await pool.query(
      `UPDATE call.analysis SET status = 'running', attempts = 2, lease_until = now() - interval '1 second'
        WHERE transcript_id = $1`,
      [abandoned],
    );
    await run();
    expect(await row(abandoned)).toMatchObject({ status: 'failed', error: 'ANALYSIS_TIMEOUT' });
    expect(chat.calls() - before).toBe(2);
  });

  it('holds calls back while the flag is off; a newer version clears the labels, not the decision', async () => {
    const call = await transcript('a');
    await queueCallAnalyses(pool);
    const flag = (on: boolean) =>
      pool.query('UPDATE conf.value SET value = $3 WHERE key = $1 AND tenant_id = $2', [
        FEATURE,
        tenants.a,
        JSON.stringify(on),
      ]);
    await flag(false);
    const before = chat.calls();
    expect(await run()).toBe(true);
    expect(await row(call)).toMatchObject({ status: 'queued', attempts: 0, paused: true });
    expect(chat.calls()).toBe(before);
    await flag(true);
    await due();
    chat.replies.push({ answer: answer('مشتری با شمارهٔ 09121234567 تماس گرفت.') });
    await run();
    const done = await row(call);
    expect(done).toMatchObject({ status: 'done', complaint: true });
    expect(done?.summary).toContain('[#]');
    expect(done?.summary).not.toMatch(/\d{7}/);
    await pool.query(
      `UPDATE call.analysis SET decision = 'dismissed', decided_by = $2, decided_at = now()
        WHERE transcript_id = $1`,
      [call, person],
    );
    await pool.query(
      `INSERT INTO call.transcript_version (tenant_id, transcript_id, number, segments, origin, created_by)
       VALUES ($1, $2, 2, '[{"start":0,"end":5,"text":"اصلاح شد."}]', 'person', $3)`,
      [tenants.a, call, person],
    );
    await pool.query('UPDATE call.transcript SET current_version = 2 WHERE id = $1', [call]);
    expect(await queueCallAnalyses(pool)).toBe(1);
    expect(await row(call)).toMatchObject({
      status: 'queued',
      transcript_version: 2,
      summary: null,
      sentiment: null,
      complaint: null,
      ai: null,
      decision: 'dismissed',
    });
  });
});
