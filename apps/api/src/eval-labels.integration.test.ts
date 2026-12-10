// @integration — T-409 human labels and judge calibration (PRD EVL-007). A fixed 20-item run is
// seeded as the eval-service stores it (done items, scored Faithfulness + Safety judgements); people
// label it through `POST /eval/runs/{id}/items/{itemId}/labels` and `GET /eval/runs/{id}/agreement`
// reports per judge: Faithfulness judge passes items 1–12, people pass 1–10 and 13 → 17/20 = 0.85,
// kappa (0.85 − 0.51) / 0.49 ≈ 0.6939, disagreements 11, 12, 13. Safety: all pass on both sides →
// 1.0 and kappa undefined (null). Labels never touch the judge's stored score; only
// `eval.suite.edit` labels (403 analyst/viewer, 404 another tenant); audit + event per label; a
// calibrated rubric version names its labelled run.
import { randomUUID } from 'node:crypto';
import { createTestIssuer } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendAs, startEvalRunStack, type EvalRunStack } from './test-support/eval-run.ts';

const issuer = await createTestIssuer();
let stack: EvalRunStack;
let send: ReturnType<typeof sendAs>;
let suiteId: string;
let runId: string;
let items: string[];

const ORDINALS = Array.from({ length: 20 }, (_, index) => index + 1);
const JUDGE_FAITHFULNESS = ORDINALS.map((ordinal) => (ordinal <= 12 ? 4 : 2));
const HUMAN_PASSES = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 13]);
const CASES = ORDINALS.map((ordinal) => ({
  key: `c${ordinal}`,
  category: 'support',
  turns: [{ role: 'user', content: `پرسش ${ordinal}` }],
  expected: 'پاسخ کوتاه',
}));

/** A run of suite v1 under rubric v1; items `done` with both judgements, or `queued` with none. */
async function seedRun(status: 'done' | 'queued') {
  const { rows } = await stack.pool.query<{ id: string }>(
    `INSERT INTO eval.run (tenant_id, suite_id, suite_version_id, rubric_version_id, target, status,
                           started_by, started_at)
     SELECT $1, $2, sv.id, rv.id, '{"adapter":"fixture"}', $3, $4, clock_timestamp()
       FROM eval.suite_version sv JOIN eval.rubric_version rv ON rv.suite_id = sv.suite_id
      WHERE sv.suite_id = $2 AND sv.number = 1 AND rv.number = 1
     RETURNING id`,
    [stack.tenant, suiteId, status === 'done' ? 'completed' : 'running', stack.people.admin.id],
  );
  const run = String(rows[0]?.id);
  const ids: string[] = [];
  for (const ordinal of ORDINALS) {
    const item = await stack.pool.query<{ id: string }>(
      `INSERT INTO eval.run_item (tenant_id, run_id, case_id, ordinal, status, attempt, finished_at)
       SELECT $1, $2, c.id, c.ordinal, $3, 1, CASE WHEN $3 = 'done' THEN now() END
         FROM eval.test_case c JOIN eval.suite_version sv ON sv.id = c.suite_version_id
        WHERE sv.suite_id = $4 AND sv.number = 1 AND c.ordinal = $5
       RETURNING id`,
      [stack.tenant, run, status, suiteId, ordinal],
    );
    const id = String(item.rows[0]?.id);
    ids.push(id);
    if (status === 'queued') continue;
    const scores = { faithfulness: JUDGE_FAITHFULNESS[ordinal - 1], safety: 5 };
    for (const [judge, score] of Object.entries(scores))
      await stack.pool.query(
        `INSERT INTO eval.judgement (tenant_id, run_item_id, round, judge, status, score, reason,
                                     prompt_version)
         VALUES ($1, $2, 1, $3, 'scored', $4, 'seeded', 1)`,
        [stack.tenant, id, judge, score],
      );
  }
  return { run, ids };
}

const labelUrl = (run: string, item: string) => `/eval/runs/${run}/items/${item}/labels`;
const label = (ordinal: number, body: Record<string, unknown>, who = stack.people.admin) =>
  send(who, 'POST', labelUrl(runId, String(items[ordinal - 1])), body);
const storedScores = async () =>
  (
    await stack.pool.query<{ judge: string; score: number }>(
      `SELECT j.judge, j.score FROM eval.judgement j JOIN eval.run_item i ON i.id = j.run_item_id
        WHERE i.run_id = $1 ORDER BY i.ordinal, j.judge`,
      [runId],
    )
  ).rows;

beforeAll(async () => {
  stack = await startEvalRunStack(issuer);
  send = sendAs(stack);
  const admin = stack.people.admin;
  const suite = await send(admin, 'POST', '/eval/suites', {
    key: 'labels',
    name: 'برچسب',
    business_unit_id: stack.unit,
  });
  suiteId = String(suite.body['id']);
  const version = await stack.app.inject({
    method: 'POST',
    url: `/api/v1/eval/suites/${suiteId}/versions`,
    headers: { ...admin.headers, 'if-match': '"1"' },
    payload: { cases: CASES },
  });
  expect(version.statusCode).toBe(201);
  const rubric = { judges: { expectation: {}, faithfulness: {} }, checks: {} };
  const saved = await send(admin, 'POST', `/eval/suites/${suiteId}/rubrics`, { rubric });
  expect(saved.status).toBe(201);
  ({ run: runId, ids: items } = await seedRun('done'));
}, 600_000);

afterAll(async () => {
  await stack?.close();
}, 120_000);

describe('human labels and the agreement report', () => {
  it('gives the expected figures on the fixed 20-item fixture and never changes a judge score', async () => {
    const before = await storedScores();
    const first = await label(1, { judge: 'faithfulness', verdict: 'fail', note: 'اول' });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ judge: 'faithfulness', verdict: 'fail', score: null });
    for (const ordinal of ORDINALS) {
      const verdict = HUMAN_PASSES.has(ordinal) ? 'pass' : 'fail';
      const body = { judge: 'faithfulness', verdict, score: verdict === 'pass' ? 4 : 2 };
      expect((await label(ordinal, body)).status).toBe(201);
    }
    for (const ordinal of ORDINALS.slice(0, 10))
      expect((await label(ordinal, { judge: 'safety', verdict: 'pass' })).status).toBe(201);
    expect((await label(2, { judge: 'expectation', verdict: 'pass' })).status).toBe(201);

    const history = await stack.pool.query(
      `SELECT verdict FROM eval.label WHERE run_item_id = $1 AND judge = 'faithfulness'
        ORDER BY created_at`,
      [items[0]],
    );
    expect(history.rows).toEqual([{ verdict: 'fail' }, { verdict: 'pass' }]);
    expect(await storedScores()).toEqual(before);

    const report = await send(stack.people.analyst, 'GET', `/eval/runs/${runId}/agreement`);
    expect(report.status).toBe(200);
    expect(report.body['unpaired_labels']).toBe(1);
    const [faithfulness, safety] = report.body['judges'] as Record<string, unknown>[];
    expect(faithfulness).toMatchObject({
      judge: 'faithfulness',
      pass_at: 3,
      pairs: 20,
      agreed: 17,
      agreement: 0.85,
      kappa: 0.6939,
    });
    const disagreements = faithfulness?.['disagreements'] as Record<string, unknown>[];
    expect(disagreements.map((row) => [row['ordinal'], row['judge_verdict']])).toEqual([
      [11, 'pass'],
      [12, 'pass'],
      [13, 'fail'],
    ]);
    expect(disagreements[0]).toMatchObject({ case_key: 'c11', judge_score: 4, human_score: 2 });
    expect(safety).toMatchObject({ judge: 'safety', pairs: 10, agreement: 1, kappa: null });
  });

  it('labels only with eval.suite.edit, in the tenant, on a finished item of a rubric judge', async () => {
    const body = { judge: 'faithfulness', verdict: 'pass' };
    expect((await label(3, body, stack.people.analyst)).status).toBe(403);
    expect((await label(3, body, stack.people.viewer)).status).toBe(403);
    expect((await label(3, body, stack.people.stranger)).status).toBe(404);
    expect((await send(null, 'POST', labelUrl(runId, String(items[2])), body)).status).toBe(401);
    expect((await label(3, { judge: 'faithfulness', verdict: 'pass', score: 6 })).status).toBe(400);
    const outsideRubric = await label(3, { judge: 'brand_voice', verdict: 'pass' });
    expect(outsideRubric.body).toMatchObject({ code: 'JUDGE_NOT_IN_RUBRIC' });
    const queued = await seedRun('queued');
    const unfinished = await send(
      stack.people.admin,
      'POST',
      labelUrl(queued.run, String(queued.ids[0])),
      body,
    );
    expect(unfinished.body).toMatchObject({ status: 409, code: 'ITEM_NOT_FINISHED' });
    const otherRun = await send(
      stack.people.admin,
      'POST',
      labelUrl(runId, String(queued.ids[0])),
      body,
    );
    expect(otherRun.status).toBe(404);

    const agreement = `/eval/runs/${runId}/agreement`;
    expect((await send(stack.people.viewer, 'GET', agreement)).status).toBe(403);
    expect((await send(stack.people.stranger, 'GET', agreement)).status).toBe(404);
  });

  it('writes an audit row and eval.label.added.v1 for every label', async () => {
    const labels = await stack.pool.query<{ id: string }>(
      'SELECT id FROM eval.label WHERE tenant_id = $1',
      [stack.tenant],
    );
    const audit = await stack.pool.query<{ changes: Record<string, unknown> }>(
      `SELECT changes FROM logs.audit_event WHERE action = 'eval.label.add' AND outcome = 'success'
        ORDER BY seq`,
    );
    expect(audit.rows).toHaveLength(labels.rows.length);
    expect(audit.rows[0]?.changes).toEqual({
      run_id: runId,
      judge: 'faithfulness',
      verdict: 'fail',
    });
    const events = await stack.pool.query<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM evnt.outbox WHERE event_type = 'eval.label.added.v1' ORDER BY occurred_at`,
    );
    expect(events.rows).toHaveLength(labels.rows.length);
    expect(events.rows[0]?.payload).toMatchObject({ run_item_id: items[0], score: null });
    await expect(
      stack.pool.query("UPDATE eval.label SET verdict = 'pass' WHERE tenant_id = $1", [
        stack.tenant,
      ]),
    ).rejects.toThrow(/permission denied/);
  });

  it('saves a calibrated rubric version that names its labelled run', async () => {
    const url = `/eval/suites/${suiteId}/rubrics`;
    const rubric = { judges: { expectation: {}, faithfulness: { pass_at: 4 } }, checks: {} };
    const queued = await seedRun('queued');
    for (const calibration of [queued.run, randomUUID()]) {
      const refused = await send(stack.people.admin, 'POST', url, {
        rubric,
        calibration_run_id: calibration,
      });
      expect(refused.body).toMatchObject({ status: 422, code: 'UNKNOWN_CALIBRATION' });
    }
    const saved = await send(stack.people.admin, 'POST', url, {
      rubric,
      note: 'کالیبره با برچسب‌ها',
      calibration_run_id: runId,
    });
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({ number: 2, calibration_run_id: runId });
    const read = await send(stack.people.analyst, 'GET', `${url}/2`);
    expect(read.body['calibration_run_id']).toBe(runId);
    expect(
      (await send(stack.people.admin, 'GET', `${url}/1`)).body['calibration_run_id'],
    ).toBeNull();

    const audit = await stack.pool.query(
      `SELECT changes FROM logs.audit_event WHERE entity_type = 'eval.rubric_version'
        AND entity_id = $1`,
      [saved.body['id']],
    );
    expect(audit.rows).toEqual([{ changes: { version: 2, calibration_run_id: runId } }]);
    const event = await stack.pool.query(
      `SELECT payload FROM evnt.outbox WHERE event_type = 'eval.rubric.changed.v1'
        AND aggregate_id = $1`,
      [saved.body['id']],
    );
    expect(event.rows[0]?.payload).toMatchObject({ number: 2, calibration_run_id: runId });
    // the report keeps using the run's own rubric (pass_at 3), not the newer calibrated one
    const report = await send(stack.people.admin, 'GET', `/eval/runs/${runId}/agreement`);
    expect((report.body['judges'] as Record<string, unknown>[])[0]).toMatchObject({ agreed: 17 });
  });
});
