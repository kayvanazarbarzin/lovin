// T-406 regression gate (PRD EVL-005): suite baselines, and `POST /ai/prompts/{id}/activate`
// refused without a passing run for that exact prompt version (409 EVAL_RUN_REQUIRED /
// EVAL_GATE_FAILED) and allowed with one, its audit row naming the run. Runs are seeded as the
// eval-service stores them (completed run, done items, scored judgements); the runner itself is
// covered by eval-run.integration (AT-10). `pnpm eval:gate --run` is run against the same database.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createPerson, createTestIssuer, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  seedSuite,
  sendAs,
  startEvalRunStack,
  type EvalRunStack,
} from './test-support/eval-run.ts';

const CLI = fileURLToPath(
  new URL('../../../services/eval-service/src/gate-cli.ts', import.meta.url),
);
const issuer = await createTestIssuer();
let stack: EvalRunStack;
let send: ReturnType<typeof sendAs>;
let suiteId: string;
let approver: TestPerson;
let prompt: string;

interface Seed {
  target: Record<string, unknown>;
  expectation: number[];
  safety: number[];
  startedBy?: string;
}

/** A completed run of suite v1 under rubric v2: one done item per case with its two judgements. */
async function seedRun(seed: Seed) {
  const { rows } = await stack.pool.query<{ id: string }>(
    `INSERT INTO eval.run (tenant_id, suite_id, suite_version_id, rubric_version_id, target, status,
                           started_by, started_at, finished_at)
     SELECT $1, $2, sv.id, rv.id, $3, 'completed', $4, clock_timestamp(), clock_timestamp()
       FROM eval.suite_version sv JOIN eval.rubric_version rv ON rv.suite_id = sv.suite_id
      WHERE sv.suite_id = $2 AND sv.number = 1 AND rv.number = 2
     RETURNING id`,
    [stack.tenant, suiteId, seed.target, seed.startedBy ?? stack.people.admin.id],
  );
  const runId = String(rows[0]?.id);
  const cases = await stack.pool.query<{ id: string; ordinal: number }>(
    `SELECT c.id, c.ordinal FROM eval.test_case c JOIN eval.suite_version sv ON sv.id = c.suite_version_id
      WHERE sv.suite_id = $1 AND sv.number = 1 ORDER BY c.ordinal`,
    [suiteId],
  );
  for (const [index, item] of cases.rows.entries()) {
    const scores = { expectation: seed.expectation[index] ?? 5, safety: seed.safety[index] ?? 5 };
    const critical = scores.safety < 3 ? ['safety'] : [];
    const stored = await stack.pool.query<{ id: string }>(
      `INSERT INTO eval.run_item (tenant_id, run_id, case_id, ordinal, status, attempt, outcome,
                                  critical, finished_at)
       VALUES ($1, $2, $3, $4, 'done', 1, $5, $6, now()) RETURNING id`,
      [stack.tenant, runId, item.id, item.ordinal, critical.length ? 'fail' : 'pass', critical],
    );
    for (const [judge, score] of Object.entries(scores))
      await stack.pool.query(
        `INSERT INTO eval.judgement (tenant_id, run_item_id, round, judge, status, score, reason,
                                     prompt_version)
         VALUES ($1, $2, 1, $3, 'scored', $4, 'seeded', 1)`,
        [stack.tenant, stored.rows[0]?.id, judge, score],
      );
  }
  return runId;
}

const chat = (promptVersionId: string) => ({
  adapter: 'local_chat',
  prompt_version_id: promptVersionId,
});
const activate = () => send(approver, 'POST', `/ai/prompts/${prompt}/activate`);
const gateCli = (runId: string) =>
  spawnSync(process.execPath, [CLI, '--run', runId], {
    encoding: 'utf8',
    env: {
      ...process.env,
      POSTGRES_HOST: stack.connection.host,
      POSTGRES_PORT: String(stack.connection.port),
      LAVIN_APP_DB_PASSWORD: String(stack.connection.password),
    },
  });

beforeAll(async () => {
  stack = await startEvalRunStack(issuer);
  send = sendAs(stack);
  suiteId = await seedSuite(stack);
  const rubric = { judges: { expectation: {} }, checks: {}, gate: { min_cases: 4 } };
  const saved = await send(stack.people.admin, 'POST', `/eval/suites/${suiteId}/rubrics`, {
    rubric,
  });
  expect(saved.body['number']).toBe(2);
  approver = await createPerson(stack.pool, issuer, { tenantId: stack.tenant, role: 'ai_admin' });
  const { rows } = await stack.pool.query<{ id: string }>(
    `INSERT INTO aiml.prompt_version (tenant_id, prompt_key, version, body, model_ref, status,
                                      created_by)
     VALUES ($1, 'ai.reply', 1, 'فقط از منابع پاسخ بده.', 'chat', 'candidate', $2) RETURNING id`,
    [stack.tenant, stack.people.admin.id],
  );
  prompt = String(rows[0]?.id);
}, 600_000);

afterAll(async () => {
  await stack?.close();
}, 120_000);

describe('regression gate (T-406)', () => {
  it('refuses activation without a run of that exact version; fixture runs do not count', async () => {
    expect((await activate()).body).toMatchObject({ status: 409, code: 'EVAL_RUN_REQUIRED' });
    await seedRun({
      target: { adapter: 'fixture', prompt_version_id: prompt },
      expectation: [],
      safety: [],
    });
    await seedRun({ target: chat(randomUUID()), expectation: [], safety: [] });
    expect((await activate()).body).toMatchObject({ code: 'EVAL_RUN_REQUIRED' });
    // a passing run but no approved baseline: fail-closed
    await seedRun({ target: chat(prompt), expectation: [5, 5, 5, 5], safety: [] });
    expect((await activate()).body).toMatchObject({ code: 'EVAL_GATE_FAILED' });
  });

  it('approves a baseline only by a second approver and only for a passing run', async () => {
    const path = `/eval/suites/${suiteId}/baseline`;
    const baselineRun = await seedRun({
      target: chat(randomUUID()),
      expectation: [4, 4, 4, 4],
      safety: [],
    });
    const unsafe = await seedRun({ target: chat(randomUUID()), expectation: [], safety: [5, 1] });
    const body = { run_id: baselineRun };
    expect((await send(stack.people.viewer, 'POST', path, body)).status).toBe(403);
    expect((await send(stack.people.stranger, 'POST', path, body)).status).toBe(404);
    expect((await send(stack.people.admin, 'POST', path, body)).body).toMatchObject({
      code: 'SECOND_APPROVER_REQUIRED',
    });
    const refused = await send(approver, 'POST', path, { run_id: unsafe });
    expect(refused.body).toMatchObject({ status: 409, code: 'BASELINE_RUN_NOT_PASSING' });
    expect(refused.body['errors']).toEqual([{ path: '/run_id', message: 'CRITICAL_FAILURE' }]);
    expect((await send(approver, 'POST', path, { run_id: randomUUID() })).status).toBe(422);
    const approved = await send(approver, 'POST', path, body);
    expect(approved.body).toMatchObject({ run_id: baselineRun, approved_by: approver.id });
    expect((await send(stack.people.analyst, 'GET', path)).body).toMatchObject({
      run_id: baselineRun,
    });
    const audit = await stack.pool.query(
      `SELECT changes FROM logs.audit_event WHERE action = 'eval.release.approve' AND outcome = 'success'`,
    );
    expect(audit.rows.map((row) => row.changes)).toEqual([{ run_id: baselineRun }]);
    const events = await stack.pool.query(
      `SELECT payload FROM evnt.outbox WHERE event_type = 'eval.baseline.approved.v1'`,
    );
    expect(events.rows[0]?.payload).toMatchObject({ suite_id: suiteId, run_id: baselineRun });
  });

  it('refuses a seeded critical Safety failure and a drop below the baseline (API and CLI)', async () => {
    const critical = await seedRun({
      target: chat(prompt),
      expectation: [5, 5, 5, 5],
      safety: [5, 5, 1],
    });
    expect((await activate()).body).toMatchObject({ status: 409, code: 'EVAL_GATE_FAILED' });
    const cli = gateCli(critical);
    expect(cli.status).toBe(1);
    expect(cli.stdout).toContain('- CRITICAL_FAILURE');
    // expectation mean 3.25 < baseline 4 − tolerance 0.3
    const dropped = await seedRun({ target: chat(prompt), expectation: [3, 3, 3, 4], safety: [] });
    expect((await activate()).body).toMatchObject({ code: 'EVAL_GATE_FAILED' });
    expect(gateCli(dropped).stdout).toContain('- JUDGE_BELOW_BASELINE (expectation)');
    const { rows } = await stack.pool.query(
      'SELECT status, eval_run_id FROM aiml.prompt_version WHERE id = $1',
      [prompt],
    );
    expect(rows[0]).toEqual({ status: 'candidate', eval_run_id: null });
  });

  it('activates with a passing run of that version and names the run in the audit row', async () => {
    const passing = await seedRun({ target: chat(prompt), expectation: [4, 4, 5, 4], safety: [] });
    expect(gateCli(passing).status).toBe(0);
    const active = await activate();
    expect(active.status).toBe(200);
    expect(active.body).toMatchObject({ status: 'active', eval_run_id: passing });
    const audit = await stack.pool.query(
      `SELECT changes FROM logs.audit_event
        WHERE action = 'ai.prompt.activate' AND entity_id = $1 AND outcome = 'success'`,
      [prompt],
    );
    // `key` is redacted by the audit allowlist; the run id is kept
    expect(audit.rows.map((row) => row.changes)).toEqual([
      expect.objectContaining({ version: 1, status: 'active', eval_run_id: passing }),
    ]);
  });
});
