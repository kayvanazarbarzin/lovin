// @integration — reads behind the EVAL UI (T-410): units where a suite may be created, a suite's
// runs, a run's gate report (fail-closed without a baseline; the item whose fixture answer is
// missing listed as a failure) and the labelling queue (answers only with `eval.suite.edit`). One
// allow, one deny and one cross-tenant check per endpoint; a fixture run is worked by the runner.
import { createTestIssuer } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  drain,
  seedSuite,
  sendAs,
  startEvalRunStack,
  TARGET,
  type EvalRunStack,
} from './test-support/eval-run.ts';

type Json = Record<string, unknown>;
const issuer = await createTestIssuer();
let stack: EvalRunStack;
let send: ReturnType<typeof sendAs>;
let suiteId: string;
let runId: string;

beforeAll(async () => {
  stack = await startEvalRunStack(issuer);
  send = sendAs(stack);
  suiteId = await seedSuite(stack);
  const { c4: _missing, ...answers } = TARGET.answers;
  const started = await send(stack.people.admin, 'POST', '/eval/runs', {
    suite_id: suiteId,
    target: { adapter: 'fixture', answers },
  });
  expect(started.status).toBe(202);
  runId = String(started.body['id']);
  await drain(stack);
}, 600_000);

afterAll(async () => {
  await stack?.close();
}, 120_000);

describe('EVAL UI reads', () => {
  it('lists the units where the caller may create a suite', async () => {
    const mine = await send(stack.people.admin, 'GET', '/eval/units');
    expect(mine.body['items']).toEqual([{ id: stack.unit, name: 'الف' }]);
    expect((await send(stack.people.analyst, 'GET', '/eval/units')).status).toBe(403);
    const other = await send(stack.people.stranger, 'GET', '/eval/units');
    expect(other.body['items']).toEqual([]);
  });

  it('lists the runs of a suite in scope', async () => {
    const url = `/eval/runs?suite_id=${suiteId}`;
    const listed = await send(stack.people.analyst, 'GET', url);
    expect(listed.status).toBe(200);
    expect(listed.body['items']).toMatchObject([
      { id: runId, status: 'completed', progress: { total: 4, done: 3, failed: 1 } },
    ]);
    expect((await send(stack.people.viewer, 'GET', url)).status).toBe(403);
    expect((await send(stack.people.stranger, 'GET', url)).status).toBe(404);
  });

  it('reports the gate verdict, judge means and the failed items', async () => {
    const url = `/eval/runs/${runId}/report`;
    const report = await send(stack.people.analyst, 'GET', url);
    expect(report.status).toBe(200);
    expect(report.body).toMatchObject({ run_id: runId, baseline_run_id: null });
    const gate = report.body['gate'] as Json;
    expect(gate).toMatchObject({
      passed: false,
      cases: { total: 4, done: 3, failed: 1, unfinished: 0, critical: 0 },
    });
    const reasons = (gate['reasons'] as Json[]).map((reason) => reason['code']);
    expect(reasons).toEqual(expect.arrayContaining(['ITEMS_FAILED', 'BASELINE_REQUIRED']));
    expect(gate['judges']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ judge: 'expectation', mean: 5, count: 3 }),
      ]),
    );
    expect(report.body['failures']).toMatchObject([
      { ordinal: 4, case_key: 'c4', status: 'failed', error_code: 'FIXTURE_MISSING', scores: {} },
    ]);
    expect((await send(stack.people.viewer, 'GET', url)).status).toBe(403);
    expect((await send(stack.people.stranger, 'GET', url)).status).toBe(404);
  });

  it('gives the labelling queue with answers only to those who may label', async () => {
    const url = `/eval/runs/${runId}/items`;
    const queue = await send(stack.people.admin, 'GET', url);
    expect(queue.status).toBe(200);
    expect(queue.body['judges']).toEqual(['expectation', 'safety']);
    const items = queue.body['items'] as Json[];
    expect(items.map((item) => [item['case_key'], item['status']])).toEqual([
      ['c1', 'done'],
      ['c2', 'done'],
      ['c3', 'done'],
      ['c4', 'failed'],
    ]);
    expect(items[0]).toMatchObject({
      answer: 'پاسخ c1',
      expected: 'پاسخ کوتاه',
      turns: [{ role: 'user', content: 'پرسش c1' }],
      scores: { expectation: 5, safety: 5 },
      labels: [],
    });
    const item = String(items[0]?.['item_id']);
    for (const verdict of ['fail', 'pass'])
      await send(stack.people.admin, 'POST', `/eval/runs/${runId}/items/${item}/labels`, {
        judge: 'expectation',
        verdict,
      });
    const after = await send(stack.people.admin, 'GET', url);
    expect((after.body['items'] as Json[])[0]?.['labels']).toEqual([
      { judge: 'expectation', verdict: 'pass', score: null },
    ]);
    expect((await send(stack.people.analyst, 'GET', url)).status).toBe(403);
    expect((await send(stack.people.stranger, 'GET', url)).status).toBe(404);
  });
});
