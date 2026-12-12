// EVAL run test stack (T-405): migrated DB with the real matrix, the API with the eval module and
// the prompt registry behind the real EVAL gate (T-406), a suite (4 cases, rubric v1 = Expectation +
// must-include) and an in-process runner that judges through a stand-in AI gateway (verdict score
// 5, 10 tokens; `broken` → output that is not JSON).
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadAccess } from '@lavin/authz';
import { runnerStep, type RunnerDeps } from '@lavin/eval-service';
import { isFeatureEnabled } from '@lavin/settings';
import { createPerson, type TestIssuer, type TestPerson } from '@lavin/test-kit';
import { expect } from 'vitest';
import { buildApp } from '../app.ts';
import { createTokenVerifier } from '../auth.ts';
import { aiRoutes } from '../modules/ai/index.ts';
import { createAuditStore } from '../modules/audit/index.ts';
import { evalRoutes, promptActivationGate, startRun } from '../modules/eval/index.ts';
import type { Embed } from '../modules/knowledge/index.ts';
import { startMigratedDatabase } from './database.ts';

type Json = Record<string, unknown>;
type Uuid = `${string}-${string}-${string}-${string}-${string}`;
export type Who = 'admin' | 'analyst' | 'viewer' | 'stranger';

const VERDICT = '{"score": 5, "reason": "خوب", "flags": []}';

function startJudge(state: { broken: boolean }) {
  const server: Server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const text = state.broken ? 'Looks fine to me.' : VERDICT;
      response.write(`event: delta\ndata: ${JSON.stringify({ text })}\n\n`);
      const done = {
        trace_id: randomUUID(),
        model_version: 'stub',
        input_tokens: 7,
        output_tokens: 3,
      };
      response.end(`event: done\ndata: ${JSON.stringify(done)}\n\n`);
    });
  });
  return new Promise<{ server: Server; url: string }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }),
    ),
  );
}

async function seedPeople(pool: import('pg').Pool, issuer: TestIssuer, tenant: Uuid) {
  const other = randomUUID();
  for (const [id, slug] of [
    [tenant, 'eval-run'],
    [other, 'eval-run-other'],
  ] as const)
    await pool.query('INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, $2)', [id, slug]);
  const { rows } = await pool.query<{ id: string }>(
    'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id',
    [tenant, 'الف'],
  );
  const unit = String(rows[0]?.id);
  const person = (role: string, unitScope = false, tenantId: Uuid = tenant) =>
    createPerson(pool, issuer, {
      tenantId,
      role,
      ...(unitScope ? { businessUnitId: unit, scope: { type: 'business_unit', id: unit } } : {}),
    });
  const people: Record<Who, TestPerson> = {
    admin: await person('ai_admin'),
    analyst: await person('analyst', true),
    viewer: await person('viewer'),
    stranger: await person('ai_admin', false, other),
  };
  return { unit, people };
}

export const CASES = ['c1', 'c2', 'c3', 'c4'].map((key) => ({
  key,
  category: 'support',
  turns: [{ role: 'user', content: `پرسش ${key}` }],
  expected: 'پاسخ کوتاه',
}));
export const TARGET = {
  adapter: 'fixture',
  answers: Object.fromEntries(CASES.map((item) => [item.key, { text: `پاسخ ${item.key}` }])),
};

/** `embed` (T-408): the eval module's embedder for RAG diagnostics; unset → none (503). */
export async function startEvalRunStack(issuer: TestIssuer, options: { embed?: Embed } = {}) {
  const started = await startMigratedDatabase(8);
  const pool = started.pool;
  const tenant = randomUUID();
  const { unit, people } = await seedPeople(pool, issuer, tenant);
  const audit = createAuditStore(pool);
  const judgeState = { broken: false };
  const judge = await startJudge(judgeState);
  const gateway = { url: judge.url, token: async () => 'token' };
  const assist = options.embed ? { assist: { pool, gateway, embed: options.embed } } : {};
  const app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    readiness: {},
    issuer: issuer.issuer,
    modules: [
      evalRoutes({ pool, audit, ...assist }),
      aiRoutes({ pool, audit, activationGate: promptActivationGate, startEvalRun: startRun }),
    ],
  });
  const runner: RunnerDeps = { pool, api: null, gateway, leaseSeconds: 30 };
  const close = async () => {
    await app.close();
    await new Promise((resolve) => judge.server.close(resolve));
    await pool.end();
    await started.database.container.stop();
  };
  const connection = started.database.app;
  return { pool, connection, app, tenant, unit, people, runner, judgeState, close };
}
export type EvalRunStack = Awaited<ReturnType<typeof startEvalRunStack>>;

export const sendAs =
  (stack: EvalRunStack) =>
  async (who: TestPerson | null, method: 'GET' | 'POST', url: string, body?: object) => {
    const reply = await stack.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: who ? who.headers : {},
      ...(body ? { payload: body } : {}),
    });
    return { status: reply.statusCode, body: reply.json<Json & { progress: Json }>() };
  };

/** A suite with the 4 cases as version 1 and rubric version 1. */
export async function seedSuite(stack: EvalRunStack) {
  const send = sendAs(stack);
  const suite = await send(stack.people.admin, 'POST', '/eval/suites', {
    key: 'runs',
    name: 'اجرا',
    business_unit_id: stack.unit,
  });
  const id = String(suite.body['id']);
  const version = await stack.app.inject({
    method: 'POST',
    url: `/api/v1/eval/suites/${id}/versions`,
    headers: { ...stack.people.admin.headers, 'if-match': '"1"' },
    payload: { cases: CASES },
  });
  expect(version.statusCode).toBe(201);
  const rubric = { judges: { expectation: {} }, checks: { must_include: {} } };
  const saved = await send(stack.people.admin, 'POST', `/eval/suites/${id}/rubrics`, { rubric });
  expect(saved.status).toBe(201);
  return id;
}

export const itemsOf = async (stack: EvalRunStack, runId: string) =>
  (
    await stack.pool.query<{
      ordinal: number;
      status: string;
      attempt: number;
      round: number;
      finished_at: Date | null;
      error_code: string | null;
    }>(
      `SELECT ordinal, status, attempt, round, finished_at, error_code FROM eval.run_item
        WHERE run_id = $1 ORDER BY ordinal`,
      [runId],
    )
  ).rows;

/** Steps until each runner is idle twice in a row (the second step completes the run). */
export async function drain(stack: EvalRunStack, runners = 1) {
  const one = async () => {
    for (let idle = 0; idle < 2;) idle = (await runnerStep(stack.runner)) === 'idle' ? idle + 1 : 0;
  };
  await Promise.all(Array.from({ length: runners }, one));
}
