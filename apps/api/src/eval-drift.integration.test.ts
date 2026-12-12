// @integration — quality drift and token usage (T-525, PRD EVL-008) on migrated PostgreSQL and the
// obs stack (Collector, Prometheus with the repo's Lavin rules, Alertmanager with its config): 20
// production answers are sampled and judged by the real job and runner (score 1); half are moved
// into the baseline window and the recent half scored 0.5, so the telegram cohort drifts. The
// worker's quality gauges (`startQualityMetrics`) over OTLP fire LavinEvalQualityDrift once,
// posted to the webhook receiver, and it resolves when the scores recover. Token totals of
// `GET /ai/usage` equal the sum of the trace rows.
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { startTelemetry, stopTelemetry } from '@lavin/observability/sdk';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import {
  createTestIssuer,
  freePort,
  startObservability,
  type StartedObservability,
} from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runProductionEval } from './production-eval.ts';
import { startQualityMetrics } from './quality-metrics.ts';
import {
  drain,
  seedSuite,
  sendAs,
  startEvalRunStack,
  type EvalRunStack,
} from './test-support/eval-run.ts';

const issuer = await createTestIssuer();
const token = randomBytes(24).toString('hex');
const posted: string[] = [];
const receiver = createServer((request, response) => {
  let body = '';
  request.on('data', (chunk: Buffer) => (body += chunk.toString()));
  request.on('end', () => {
    posted.push(body);
    response.end('{}');
  });
});
let stack: EvalRunStack;
let obs: StartedObservability | undefined;

async function setting(key: string, value: unknown) {
  await stack.pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4)`,
    [key, stack.tenant, JSON.stringify(value), stack.people.admin.id],
  );
}

async function seedAnswers() {
  await stack.pool.query(
    `WITH trace AS (
       INSERT INTO aiml.response_trace (tenant_id, correlation_id, model_version, purpose, channel,
         input_tokens, output_tokens, created_at)
       SELECT $1, gen_random_uuid(), 'qwen:test', 'ai.reply', 'telegram', 100 + g, 10,
              now() - interval '1 hour'
         FROM generate_series(1, 20) AS g
       RETURNING id, tenant_id)
     INSERT INTO aiml.trace_exchange (trace_id, tenant_id, question, answer)
     SELECT id, tenant_id, 'ساعت کاری؟', 'نه تا پنج' FROM trace`,
    [stack.tenant],
  );
  // internal calls (judges, classifiers): tokens without a channel
  await stack.pool.query(
    `INSERT INTO aiml.response_trace (tenant_id, correlation_id, model_version, input_tokens,
       output_tokens, created_at)
     SELECT $1, gen_random_uuid(), 'qwen:test', 40, 4, now() - interval '2 hours'
       FROM generate_series(1, 5)`,
    [stack.tenant],
  );
}

/** Scores of the recent window's run items (the baseline keeps the judge's 1). */
async function scoreRecent(score: number) {
  await stack.pool.query(
    `UPDATE eval.run_item ri SET score = $2
       FROM eval.production_sample ps JOIN eval.test_case c ON c.key = ps.id::text
      WHERE ri.case_id = c.id AND ps.tenant_id = $1 AND ps.answered_at > now() - interval '7 days'`,
    [stack.tenant, score],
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
    rules: [{ channel: 'telegram', rate: 1, daily_max: 1000 }],
  });
  await setting('eval.quality_drift', {
    threshold: 0.1,
    window_days: 7,
    baseline_days: 28,
    min_samples: 5,
  });
  await seedAnswers();
  while (await runProductionEval({ pool: stack.pool, tenantId: stack.tenant }));
  await drain(stack);
  await stack.pool.query(
    `UPDATE eval.production_sample SET answered_at = now() - interval '10 days'
      WHERE id IN (SELECT id FROM eval.production_sample WHERE tenant_id = $1
                    ORDER BY id LIMIT 10)`,
    [stack.tenant],
  );
  await scoreRecent(0.5);
}, 900_000);

afterAll(async () => {
  await stopTelemetry();
  receiver.close();
  await obs?.stop();
  await stack?.close();
}, 120_000);

describe('quality drift and token usage (T-525)', () => {
  it('reports the drifting cohort and token totals equal to the traces', async () => {
    const send = sendAs(stack);
    const drift = await send(stack.people.admin, 'GET', '/eval/production/drift');
    expect(drift.status).toBe(200);
    expect(drift.body['items']).toEqual([
      {
        channel: 'telegram',
        purpose: 'ai.reply',
        current_mean: 0.5,
        current_samples: 10,
        baseline_mean: 1,
        baseline_samples: 10,
        drop: 0.5,
        drifting: true,
      },
    ]);
    const usage = await send(stack.people.admin, 'GET', '/ai/usage');
    expect(usage.status).toBe(200);
    const items = usage.body['items'] as { calls: number; input_tokens: number }[];
    const { rows } = await stack.pool.query<{ calls: number; input_tokens: number }>(
      `SELECT count(*)::int AS calls, sum(input_tokens)::int AS input_tokens
         FROM aiml.response_trace WHERE tenant_id = $1`,
      [stack.tenant],
    );
    const sum = (key: 'calls' | 'input_tokens') =>
      items.reduce((total, item) => total + item[key], 0);
    expect({ calls: sum('calls'), input_tokens: sum('input_tokens') }).toEqual(rows[0]);
    expect((await send(stack.people.analyst, 'GET', '/ai/usage')).status).toBe(403);
    expect((await send(stack.people.viewer, 'GET', '/eval/production/drift')).status).toBe(403);
  });

  it('fires LavinEvalQualityDrift once and resolves it when the scores recover', async () => {
    const port = await freePort();
    receiver.listen(port, '0.0.0.0');
    await once(receiver, 'listening');
    obs = await startObservability({
      webhookUrl: `http://host.docker.internal:${port}/alerts`,
      token,
    });
    Object.assign(process.env, {
      OTEL_EXPORTER_OTLP_ENDPOINT: obs.otlpEndpoint,
      OTEL_METRIC_EXPORT_INTERVAL: '5000',
      OTEL_TRACES_EXPORTER: 'none',
      OTEL_LOGS_EXPORTER: 'none',
    });
    startTelemetry('lavin-worker');
    startQualityMetrics({ pool: stack.pool, tenantId: stack.tenant });
    const drifts = (status: string) =>
      posted
        .flatMap((body) => (JSON.parse(body) as { alerts: Alert[] }).alerts)
        .filter((alert) => alert.labels['alertname'] === 'LavinEvalQualityDrift')
        .filter((alert) => alert.status === status);
    await waitFor(() => drifts('firing').length > 0, 360_000);
    expect(drifts('firing').map((alert) => alert.labels['channel'])).toEqual(['telegram']);
    await scoreRecent(1);
    await waitFor(() => drifts('resolved').length > 0, 480_000);
    expect(drifts('resolved').map((alert) => alert.labels['purpose'])).toEqual(['ai.reply']);
  }, 900_000);
});

interface Alert {
  status: string;
  labels: Record<string, string>;
}

async function waitFor(done: () => boolean, timeoutMs: number) {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    if (done()) return;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  throw new Error('condition not reached in time');
}
