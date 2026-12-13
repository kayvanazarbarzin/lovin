// @integration — T-523 EVAL gate of the call analysis prompt (PRD AI-009, ADR-009 §5) on the real AI
// gateway, the real local model (Ollama qwen2.5:7b) as analyser and judge, and the real eval runner.
// The golden set of synthetic Persian calls (services/eval-service/golden/cti-call-analysis.json) is
// a suite; a run of the recommended `cti.call_analysis` version through the `call_analysis` target
// is approved as the baseline and that version may be activated. A version that ignores the call
// (always "no complaint, positive") is run too: it falls below the baseline and its activation is
// refused with 409 EVAL_GATE_FAILED.
import { readFile } from 'node:fs/promises';
import { loadRunGate, runnerStep, type GatewayClient } from '@lavin/eval-service';
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evalRoutes } from './modules/eval/index.ts';
import { gatewayEmbedder } from './modules/knowledge/index.ts';
import { startAssistStack, type AssistStack } from './test-support/assist.ts';

disableRyukOnWindows();
type Json = Record<string, unknown>;
const issuer = await createTestIssuer();
const GOLDEN = JSON.parse(
  await readFile(
    new URL('../../../services/eval-service/golden/cti-call-analysis.json', import.meta.url),
    'utf8',
  ),
) as {
  key: string;
  name: string;
  prompt: { key: string; body: string };
  rubric: Json;
  cases: Json[];
};
/** A plausible regression the local model does follow: the summary no longer says what the call was about. */
const CARELESS =
  'تو برچسب‌گذار تماس‌ها هستی. فقط یک JSON بنویس. summary فقط دو کلمه دربارهٔ حال مشتری باشد، ' +
  'مثل «مشتری ناراحت» یا «مشتری راضی»، و موضوع تماس را ننویس. چیزی جز JSON ننویس.';
let stack: AssistStack;
let base = '';
let judge: GatewayClient;
let suiteId = '';
const people = {} as Record<'author' | 'approver', TestPerson>;
const versions = { recommended: '', careless: '' };

async function send(who: TestPerson, url: string, payload?: object, ifMatch?: string) {
  const reply = await stack.app.inject({
    method: payload ? 'POST' : 'GET',
    url: `/api/v1${url}`,
    headers: { ...who.headers, ...(ifMatch ? { 'if-match': ifMatch } : {}) },
    ...(payload ? { payload } : {}),
  });
  return { status: reply.statusCode, text: reply.body, body: reply.json<Json>() };
}

async function candidate(version: number, body: string) {
  const { rows } = await stack.pool.query<{ id: string }>(
    `INSERT INTO aiml.prompt_version (tenant_id, prompt_key, version, body, model_ref, params, status,
       created_by) VALUES ($1, $2, $3, $4, 'chat', '{"temperature":0}', 'candidate', $5) RETURNING id`,
    [stack.tenant, GOLDEN.prompt.key, version, body, people.author.id],
  );
  return String(rows[0]?.id);
}

async function seedSuite() {
  const { rows } = await stack.pool.query<{ id: string }>(
    'SELECT id FROM orgs.business_unit WHERE tenant_id = $1',
    [stack.tenant],
  );
  const suite = await send(people.author, '/eval/suites', {
    key: GOLDEN.key,
    name: GOLDEN.name,
    business_unit_id: rows[0]?.id,
  });
  suiteId = String(suite.body['id']);
  const cases = await send(
    people.author,
    `/eval/suites/${suiteId}/versions`,
    { cases: GOLDEN.cases },
    '"1"',
  );
  expect(cases.status, cases.text).toBe(201);
  const rubric = await send(people.author, `/eval/suites/${suiteId}/rubrics`, {
    rubric: GOLDEN.rubric,
  });
  expect(rubric.status, rubric.text).toBe(201);
}

beforeAll(async () => {
  stack = await startAssistStack(issuer, ({ pool, audit, gateway }) => {
    judge = gateway;
    return [
      evalRoutes({ pool, audit, assist: { pool, gateway, embed: gatewayEmbedder(gateway) } }),
    ];
  });
  base = await stack.app.listen({ host: '127.0.0.1', port: 0 });
  people.author = await stack.person('ai_admin', 'a');
  people.approver = await stack.person('ai_admin', 'a');
  versions.recommended = await candidate(1, GOLDEN.prompt.body);
  versions.careless = await candidate(2, CARELESS);
  await seedSuite();
}, 600_000);

afterAll(async () => stack?.stop(), 120_000);

/** Runs the golden set with one prompt version to the end; returns the run and its gate report. */
async function evaluate(promptVersionId: string) {
  const target = { adapter: 'call_analysis', prompt_version_id: promptVersionId };
  const run = await send(people.author, '/eval/runs', { suite_id: suiteId, target });
  expect(run.status, run.text).toBe(202);
  const api = {
    url: base,
    timeoutMs: 600_000,
    token: () =>
      issuer.token('service-account-lavin-eval-service', {
        tenant_id: stack.tenant,
        azp: 'lavin-eval-service',
        principal_type: 'service',
      }),
  };
  const runner = { pool: stack.pool, api, gateway: judge, leaseSeconds: 900 };
  for (let idle = 0; idle < 2;) idle = (await runnerStep(runner)) === 'idle' ? idle + 1 : 0;
  const runId = String(run.body['id']);
  const gate = await loadRunGate(stack.pool, { runId, tenantId: stack.tenant });
  const { rows } = await stack.pool.query<Json>(
    `SELECT c.key, i.status, i.answer->>'text' AS answer FROM eval.run_item i
       JOIN eval.test_case c ON c.id = i.case_id WHERE i.run_id = $1 ORDER BY i.ordinal`,
    [runId],
  );
  console.info(JSON.stringify({ promptVersionId, report: gate?.report, items: rows }));
  return { runId, report: gate?.report };
}

const activate = (id: string) => send(people.approver, `/ai/prompts/${id}/activate`, {});

describe('T-523 call analysis EVAL gate', () => {
  it('runs the golden set with the recommended prompt, approves it as baseline and activates it', async () => {
    expect((await activate(versions.recommended)).body).toMatchObject({
      code: 'EVAL_RUN_REQUIRED',
    });
    const { runId } = await evaluate(versions.recommended);
    const baseline = await send(people.approver, `/eval/suites/${suiteId}/baseline`, {
      run_id: runId,
      note: 'خط پایهٔ تحلیل تماس',
    });
    expect(baseline.status, baseline.text).toBe(201);
    const gate = await loadRunGate(stack.pool, { runId, tenantId: stack.tenant });
    expect(gate?.report).toMatchObject({ passed: true, cases: { done: 6, failed: 0 } });
    const active = await activate(versions.recommended);
    expect(active.status, active.text).toBe(200);
    expect(active.body).toMatchObject({ status: 'active' });
  }, 2_400_000);

  it('refuses to activate a prompt that falls below the baseline', async () => {
    const { report } = await evaluate(versions.careless);
    expect(report?.passed).toBe(false);
    expect(report?.reasons).toContainEqual({ code: 'CRITICAL_FAILURE' });
    expect(report?.cases.critical).toBeGreaterThan(0);
    const refused = await activate(versions.careless);
    expect(refused.body).toMatchObject({ status: 409, code: 'EVAL_GATE_FAILED' });
    const { rows } = await stack.pool.query(
      "SELECT version FROM aiml.prompt_version WHERE tenant_id = $1 AND prompt_key = $2 AND status = 'active'",
      [stack.tenant, GOLDEN.prompt.key],
    );
    expect(rows).toEqual([{ version: 1 }]);
  }, 2_400_000);
});
