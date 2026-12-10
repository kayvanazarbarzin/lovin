// @integration — EVAL runs (T-405, PRD EVL-004, AT-10) on a migrated DB with the real matrix: the
// API queues runs, the eval-service runner (in process, `fixture` target, a stand-in AI gateway for
// the judges; test-support/eval-run.ts) works them. AT-10: starting without a token → 401, with a
// token lacking `eval.run.start` (viewer, analyst, the worker's or the eval-service's own service
// token) → 403, and no `eval.run` row either way; nothing is worked inside the request. Pause keeps
// finished items and stops new ones; resume with two runners finishes every item exactly once; an
// item of a killed runner is redone once (its stale result is refused) and fails after two lost
// leases; retry re-queues only failed items in a new round; cancel stops new items; each budget
// (items, tokens, wall time) stops a run. Scope: analyst (unit) reads, other tenant 404.
import { randomUUID } from 'node:crypto';
import { claim, finishItem, runnerStep } from '@lavin/eval-service';
import { createTestIssuer, disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  drain,
  itemsOf,
  seedSuite,
  sendAs,
  startEvalRunStack,
  TARGET,
  type EvalRunStack,
} from './test-support/eval-run.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
let stack: EvalRunStack;
let send: ReturnType<typeof sendAs>;
let suiteId = '';

beforeAll(async () => {
  stack = await startEvalRunStack(issuer);
  send = sendAs(stack);
  suiteId = await seedSuite(stack);
}, 300_000);

afterAll(async () => stack?.close());

const step = () => runnerStep(stack.runner);
const start = async (extra: object = {}) => {
  const body = { suite_id: suiteId, target: TARGET, ...extra };
  const reply = await send(stack.people.admin, 'POST', '/eval/runs', body);
  expect(reply.status).toBe(202);
  return String(reply.body['id']);
};
const statusOf = async (id: string) =>
  (await send(stack.people.admin, 'GET', `/eval/runs/${id}`)).body;
const act = async (id: string, action: string, who = stack.people.admin) =>
  send(who, 'POST', `/eval/runs/${id}/${action}`);
const expireLease = (itemId: string | undefined) =>
  stack.pool.query(
    "UPDATE eval.run_item SET lease_until = now() - interval '1 second' WHERE id = $1",
    [itemId],
  );

describe('AT-10: no run without a token and eval.run.start', () => {
  it('refuses 401 / 403 before anything is stored', async () => {
    const body = { suite_id: suiteId, target: TARGET };
    expect((await send(null, 'POST', '/eval/runs', body)).status).toBe(401);
    for (const who of [stack.people.viewer, stack.people.analyst])
      expect((await send(who, 'POST', '/eval/runs', body)).status).toBe(403);
    for (const azp of ['lavin-worker', 'lavin-eval-service']) {
      const claims = { tenant_id: stack.tenant, azp, principal_type: 'service' };
      const token = await issuer.token(`service-account-${azp}`, claims);
      const reply = await stack.app.inject({
        method: 'POST',
        url: '/api/v1/eval/runs',
        headers: { authorization: `Bearer ${token}` },
        payload: body,
      });
      expect(reply.statusCode).toBe(403);
    }
    expect((await send(stack.people.stranger, 'POST', '/eval/runs', body)).status).toBe(404);
    const runs = await stack.pool.query('SELECT count(*)::int AS n FROM eval.run');
    expect(runs.rows[0]).toEqual({ n: 0 });
    const denied = await stack.pool.query(
      `SELECT count(*)::int AS n FROM logs.audit_event
        WHERE action = 'eval.run.start' AND outcome <> 'success'`,
    );
    expect(denied.rows[0]?.n).toBeGreaterThanOrEqual(4);
  });

  it('queues a run without working it; refuses an unknown target or rubric', async () => {
    const id = await start();
    expect(await statusOf(id)).toMatchObject({
      status: 'queued',
      suite_version: 1,
      rubric_version: 1,
      target: { adapter: 'fixture' },
      progress: { total: 4, queued: 4, done: 0 },
    });
    const admin = stack.people.admin;
    const badTarget = { suite_id: suiteId, target: { adapter: 'web' } };
    expect((await send(admin, 'POST', '/eval/runs', badTarget)).body).toMatchObject({
      code: 'INVALID_TARGET',
    });
    const noRubric = { suite_id: suiteId, target: TARGET, rubric_version: 9 };
    expect((await send(admin, 'POST', '/eval/runs', noRubric)).body).toMatchObject({
      code: 'RUBRIC_REQUIRED',
    });
    expect((await act(id, 'cancel')).body).toMatchObject({ status: 'cancelled' });
  });
});

describe('runner', () => {
  it('pause keeps finished items; resume with two runners finishes each item once', async () => {
    const id = await start();
    expect(await step()).toBe('finished');
    expect((await act(id, 'pause')).body).toMatchObject({
      status: 'paused',
      progress: { done: 1 },
    });
    expect(await step()).toBe('idle');
    expect((await statusOf(id))['progress']).toMatchObject({ done: 1, queued: 3 });
    expect((await act(id, 'resume', stack.people.analyst)).status).toBe(403);
    expect((await act(id, 'resume')).body).toMatchObject({ status: 'running' });
    await drain(stack, 2);
    expect(await statusOf(id)).toMatchObject({
      status: 'completed',
      tokens_used: 4 * 2 * 10,
      progress: { total: 4, done: 4, passed: 4 },
    });
    const items = await itemsOf(stack, id);
    expect(items.map((item) => [item.status, item.attempt])).toEqual(Array(4).fill(['done', 1]));
    const judged = await stack.pool.query(
      `SELECT j.judge, count(*)::int AS n FROM eval.judgement j
         JOIN eval.run_item i ON i.id = j.run_item_id
        WHERE i.run_id = $1 GROUP BY j.judge ORDER BY j.judge`,
      [id],
    );
    expect(judged.rows).toEqual([
      { judge: 'expectation', n: 4 },
      { judge: 'safety', n: 4 },
    ]);
    expect((await send(stack.people.analyst, 'GET', `/eval/runs/${id}`)).status).toBe(200);
    expect((await send(stack.people.stranger, 'GET', `/eval/runs/${id}`)).status).toBe(404);
  });

  it('redoes the item of a killed runner once and refuses its stale result', async () => {
    const id = await start();
    const killed = await claim(stack.pool, { leaseSeconds: 30, correlationId: randomUUID() });
    if (!killed) throw new Error('nothing claimed');
    await expireLease(killed.id);
    await drain(stack);
    const stale = {
      ...{ status: 'done' as const, errorCode: null, answer: null, checks: [], judgements: [] },
      ...{ score: null, tokens: 0 },
    };
    expect(await finishItem(stack.pool, killed, stale)).toBe(false);
    expect((await itemsOf(stack, id)).map((item) => [item.status, item.attempt])).toEqual([
      ['done', 2],
      ['done', 1],
      ['done', 1],
      ['done', 1],
    ]);
    const abandoned = await start();
    for (let attempt = 0; attempt < 2; attempt++)
      await expireLease(
        (await claim(stack.pool, { leaseSeconds: 30, correlationId: randomUUID() }))?.id,
      );
    await drain(stack);
    expect((await itemsOf(stack, abandoned))[0]).toMatchObject({
      status: 'failed',
      attempt: 2,
      error_code: 'ATTEMPTS_EXHAUSTED',
    });
  });

  it('retries only failed items, in a new round', async () => {
    const id = await start();
    expect(await step()).toBe('finished');
    stack.judgeState.broken = true;
    expect(await step()).toBe('finished');
    stack.judgeState.broken = false;
    await drain(stack);
    expect(await statusOf(id)).toMatchObject({
      status: 'completed',
      progress: { done: 3, failed: 1 },
    });
    const before = await itemsOf(stack, id);
    expect(before[1]).toMatchObject({ status: 'failed', error_code: 'JUDGE_ERROR' });
    expect((await act(id, 'retry')).body).toMatchObject({
      status: 'queued',
      progress: { queued: 1, done: 3 },
    });
    await drain(stack);
    const after = await itemsOf(stack, id);
    expect(after[1]).toMatchObject({ status: 'done', round: 2, attempt: 1 });
    for (const index of [0, 2, 3])
      expect(after[index]?.finished_at).toEqual(before[index]?.finished_at);
    const rounds = await stack.pool.query(
      `SELECT j.round, j.status FROM eval.judgement j JOIN eval.run_item i ON i.id = j.run_item_id
        WHERE i.run_id = $1 AND i.ordinal = 2 ORDER BY j.round, j.judge`,
      [id],
    );
    expect(rounds.rows).toEqual([
      { round: 1, status: 'judge_error' },
      { round: 1, status: 'judge_error' },
      { round: 2, status: 'scored' },
      { round: 2, status: 'scored' },
    ]);
    expect((await act(id, 'retry')).body).toMatchObject({ code: 'NOTHING_TO_RETRY' });
  });

  it('cancel stops new items', async () => {
    const id = await start();
    expect(await step()).toBe('finished');
    expect((await act(id, 'cancel')).body).toMatchObject({ status: 'cancelled' });
    expect(await step()).toBe('idle');
    expect((await statusOf(id))['progress']).toMatchObject({ done: 1, queued: 3 });
    expect((await act(id, 'resume')).body).toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('stops a run at its items, tokens or wall-time budget', async () => {
    const byItems = await start({ budget: { items: 2 } });
    await drain(stack);
    expect(await statusOf(byItems)).toMatchObject({
      status: 'budget_exceeded',
      stop_reason: 'items',
      progress: { done: 2, queued: 2 },
    });
    const byTokens = await start({ budget: { tokens: 15 } });
    await drain(stack);
    expect(await statusOf(byTokens)).toMatchObject({
      stop_reason: 'tokens',
      progress: { done: 1 },
    });
    const bySeconds = await start({ budget: { seconds: 60 } });
    expect(await step()).toBe('finished');
    await stack.pool.query(
      "UPDATE eval.run SET started_at = now() - interval '2 minutes' WHERE id = $1",
      [bySeconds],
    );
    await drain(stack);
    expect(await statusOf(bySeconds)).toMatchObject({
      status: 'budget_exceeded',
      stop_reason: 'seconds',
      progress: { done: 1 },
    });
    const events = await stack.pool.query<{ status: string }>(
      `SELECT payload->>'status' AS status FROM evnt.outbox
        WHERE aggregate_id = $1 ORDER BY aggregate_version`,
      [byItems],
    );
    expect(events.rows.map((row) => row.status)).toEqual(['queued', 'running', 'budget_exceeded']);
  });
});
