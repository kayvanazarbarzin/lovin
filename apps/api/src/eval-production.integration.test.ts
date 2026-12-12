// @integration — production sample evaluation (T-524, PRD EVL-008, ADR-009) on migrated
// PostgreSQL: 1 000 seeded production traces whose kept exchanges all carry the PII fixture are
// sampled by the real job (`runProductionEval`) under `eval.production_sampling`; the job's
// scheduled run of the production suite is worked by the in-process runner (stand-in judge, score
// 5) and read by cohort through the API under `eval.run.view`.
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { createPerson, createTestIssuer, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runProductionEval } from './production-eval.ts';
import {
  drain,
  seedSuite,
  sendAs,
  startEvalRunStack,
  type EvalRunStack,
} from './test-support/eval-run.ts';

const issuer = await createTestIssuer();
const PII = [
  '09121234567',
  '۰۹۱۲۱۲۳۴۵۶۷',
  '+98 912 123 4567',
  '0013542419',
  '6037-9912-3456-7893',
  'ali.rezaei@example.com',
  'IR820540102680020817909002',
  '0101234567001',
];
const QUESTION = `سلام، شماره من ${PII.slice(0, 4).join(' و ')} است؛ وضعیت سفارشم؟`;
const ANSWER = `کارت ${PII[4]} و ایمیل ${PII[5]} و شبا ${PII[6]} و حساب ${PII[7]} ثبت شد.`;
let stack: EvalRunStack;
let otherAnalyst: TestPerson;

/** Mulberry32: the job's draws are fixed, so the counts are the same on every run. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

async function setting(key: string, value: unknown) {
  await stack.pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4)`,
    [key, stack.tenant, JSON.stringify(value), stack.people.admin.id],
  );
}

async function seedTraces() {
  await stack.pool.query(
    `WITH trace AS (
       INSERT INTO aiml.response_trace (tenant_id, correlation_id, model_version, purpose, channel,
         created_at)
       SELECT $1, gen_random_uuid(), 'qwen:test', 'ai.reply',
              CASE WHEN g <= 800 THEN 'telegram' ELSE 'app' END, now() - interval '5 minutes'
         FROM generate_series(1, 1000) AS g
       RETURNING id, tenant_id)
     INSERT INTO aiml.trace_exchange (trace_id, tenant_id, question, answer)
     SELECT id, tenant_id, $2, $3 FROM trace`,
    [stack.tenant, QUESTION, ANSWER],
  );
}

beforeAll(async () => {
  stack = await startEvalRunStack(issuer);
  await syncDefinitions(stack.pool, CATALOG);
  await seedSuite(stack);
  await setting('feature.eval.production', true);
  await setting('eval.production_sampling', {
    suite_key: 'runs',
    run_every_hours: 24,
    rules: [
      { channel: 'telegram', rate: 0.2, daily_max: 10_000 },
      { channel: 'app', rate: 1, daily_max: 30 },
    ],
  });
  const { rows } = await stack.pool.query<{ id: string }>(
    "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'ب') RETURNING id",
    [stack.tenant],
  );
  const unit = String(rows[0]?.id);
  otherAnalyst = await createPerson(stack.pool, issuer, {
    tenantId: stack.tenant,
    role: 'analyst',
    businessUnitId: unit,
    scope: { type: 'business_unit', id: unit },
  });
  await seedTraces();
}, 900_000);

afterAll(async () => {
  await stack?.close();
});

const samples = async () =>
  (
    await stack.pool.query<{ channel: string; question: string; answer: string; run_id: string }>(
      'SELECT channel, question, answer, run_id FROM eval.production_sample WHERE tenant_id = $1',
      [stack.tenant],
    )
  ).rows;

describe('production sample evaluation', () => {
  it('samples at the rule rate within the daily maximum and deletes every exchange it read', async () => {
    const deps = { pool: stack.pool, tenantId: stack.tenant, random: seeded(524) };
    let steps = 1;
    while (await runProductionEval(deps)) steps += 1;
    expect(steps).toBe(3);
    const rows = await samples();
    const telegram = rows.filter((row) => row.channel === 'telegram').length;
    expect(Math.abs(telegram - 160)).toBeLessThanOrEqual(40);
    expect(rows.filter((row) => row.channel === 'app')).toHaveLength(30);
    const left = await stack.pool.query('SELECT 1 FROM aiml.trace_exchange');
    expect(left.rowCount).toBe(0);
  });

  it('stores samples without any of the fixture PII', async () => {
    const rows = await samples();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows)
      for (const value of PII) {
        expect(row.question).not.toContain(value);
        expect(row.answer).not.toContain(value);
      }
  });

  it('scores the samples in one scheduled run and reports them by cohort', async () => {
    const runs = new Set((await samples()).map((row) => row.run_id));
    expect(runs.size).toBe(1);
    await drain(stack);
    const send = sendAs(stack);
    const report = await send(stack.people.admin, 'GET', '/eval/production/cohorts');
    expect(report.status).toBe(200);
    const items = report.body['items'] as Record<string, unknown>[];
    expect(items.map((item) => [item['channel'], item['judged'] === item['samples']])).toEqual([
      ['app', true],
      ['telegram', true],
    ]);
    expect(items.every((item) => typeof item['mean_score'] === 'number')).toBe(true);
    expect((await send(stack.people.analyst, 'GET', '/eval/production/cohorts')).body).toEqual(
      report.body,
    );
    expect((await send(otherAnalyst, 'GET', '/eval/production/cohorts')).body).toEqual({
      items: [],
    });
    expect((await send(stack.people.viewer, 'GET', '/eval/production/cohorts')).status).toBe(403);
    expect((await send(stack.people.stranger, 'GET', '/eval/production/cohorts')).status).toBe(404);
  });

  it('starts no second run before the next one is due', async () => {
    const before = await stack.pool.query('SELECT id FROM eval.run WHERE tenant_id = $1', [
      stack.tenant,
    ]);
    await stack.pool.query(
      `INSERT INTO aiml.trace_exchange (trace_id, tenant_id, question, answer)
       SELECT id, tenant_id, 'پرسش', 'پاسخ' FROM aiml.response_trace
        WHERE tenant_id = $1 AND channel = 'telegram'
          AND id NOT IN (SELECT trace_id FROM eval.production_sample) LIMIT 50`,
      [stack.tenant],
    );
    await runProductionEval({ pool: stack.pool, tenantId: stack.tenant, random: () => 0 });
    const after = await stack.pool.query('SELECT id FROM eval.run WHERE tenant_id = $1', [
      stack.tenant,
    ]);
    expect(after.rowCount).toBe(before.rowCount);
    expect((await samples()).filter((row) => row.run_id === null).length).toBeGreaterThan(0);
  });
});
