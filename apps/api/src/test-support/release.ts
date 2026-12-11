// Test stack of E2E-04 (T-407): a migrated DB with the real matrix, Flowable 7.2 + Lavin's listener
// with BPM-AI-CHANGE-01 deployed, a tenant whose AI team owns the `ai` board, two AI owners
// (`ai_admin`, plus a tenant role that lets them see and move their team's cards: the template
// `ai_admin` has no task permissions), the prompt registry, eval and tasks APIs (the release hook on
// `ai_release` cards), outsiders for the deny cases, an event pump with the projector and the release starter, the release
// service tasks run as apps/worker runs them, and the real eval runner. One stand-in HTTP server
// answers what the runner asks: the `local_chat` answers (`/api/v1/eval/internal/answer`; the chat
// core behind it is covered with Ollama by eval-target) and the judges (`/v1/chat`, score 5).
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadAccess } from '@lavin/authz';
import { aiChangeRelease, toBpmnXml } from '@lavin/bpmn';
import { runnerStep, type RunnerDeps } from '@lavin/eval-service';
import { createPerson, createTestIssuer, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import { Network } from 'testcontainers';
import { buildApp } from '../app.ts';
import { createTokenVerifier } from '../auth.ts';
import {
  aiRoutes,
  RELEASE_CARD,
  releaseHook,
  releaseStepHandlers,
  startReleaseProcess,
} from '../modules/ai/index.ts';
import { createAuditStore } from '../modules/audit/index.ts';
import { evalRoutes, promptActivationGate, startRun } from '../modules/eval/index.ts';
import { taskProjector, tasksRoutes } from '../modules/tasks/index.ts';
import { startMigratedDatabase } from './database.ts';
import { createBoard, eventPump, startEngine, type Column } from './slice.ts';

type Issuer = Awaited<ReturnType<typeof createTestIssuer>>;
type Engine = Awaited<ReturnType<typeof startEngine>>;
export type Topic =
  'ai.release.evaluate' | 'ai.release.stage' | 'ai.release.check' | 'ai.release.rollback';

const VERDICT = '{"score": 5, "reason": "خوب", "flags": []}';
const ANSWER = { kind: 'answer', text: 'پاسخ کوتاه از منبع', citations: [], trace: null };
const COLUMNS: Column[] = [
  ['awaiting', 'در انتظار', null, false],
  ['approved', 'تأیید شد', 'approved', false],
  ['rejected', 'رد شد', 'rejected', true],
  ['checked', 'بررسی شد', 'checked', false],
  ['rolled_back', 'بازگردانده شد', 'rolled_back', true],
];
const BOARD_PERMISSIONS = ['tasks.board.view', 'tasks.task.view', 'tasks.task.transition'];

function reply(
  request: { url?: string | undefined },
  response: import('node:http').ServerResponse,
) {
  if (request.url?.startsWith('/api/v1/eval/internal/answer')) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(ANSWER));
    return;
  }
  const done = { trace_id: randomUUID(), model_version: 'stub', input_tokens: 7, output_tokens: 3 };
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(
    `event: delta\ndata: ${JSON.stringify({ text: VERDICT })}\n\n` +
      `event: done\ndata: ${JSON.stringify(done)}\n\n`,
  );
}

function startStandIn() {
  const server: Server = createServer((request, response) => {
    request.resume();
    request.on('end', () => reply(request, response));
  });
  return new Promise<{ server: Server; url: string }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }),
    ),
  );
}

/** A tenant role that lets its holders see and move their team's cards. */
async function boardRole(pool: pg.Pool, tenant: string) {
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO auth.role (tenant_id, key, name_fa) VALUES ($1, 'ai_board', 'بُرد AI') RETURNING id",
    [tenant],
  );
  const role = String(rows[0]?.id);
  await pool.query(
    `INSERT INTO auth.role_permission (role_id, permission_key, default_scope)
     SELECT $1, key, 'team' FROM unnest($2::text[]) AS key`,
    [role, BOARD_PERMISSIONS],
  );
  return role;
}

async function seedOrg(pool: pg.Pool, issuer: Issuer, tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e04', 'انتشار')", [
    tenant,
  ]);
  const one = async (sql: string, values: unknown[]) =>
    String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);
  const unit = await one(
    'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id',
    [tenant, 'هوش مصنوعی'],
  );
  const team = await one(
    'INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
    [tenant, unit, 'تیم AI'],
  );
  const role = await boardRole(pool, tenant);
  const owner = async () => {
    const person = await createPerson(pool, issuer, {
      tenantId: tenant,
      role: 'ai_admin',
      teams: [team],
    });
    await pool.query(
      `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
       VALUES ($1, 'user', $2, $3, 'tenant')`,
      [tenant, person.id, role],
    );
    return person;
  };
  const people: Record<'author' | 'owner', TestPerson> = {
    author: await owner(),
    owner: await owner(),
  };
  const board = await createBoard(pool, tenant, {
    key: 'ai',
    name: 'بُرد AI',
    team,
    columns: COLUMNS,
  });
  return { unit, team, people, board };
}

/** A brand approver of the unit (`ai.prompt.view` at unit scope, no edit) and another tenant's AI admin. */
async function seedOutsiders(
  pool: pg.Pool,
  issuer: Issuer,
  input: { tenant: string; unit: string },
) {
  const other = randomUUID();
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e04-b', 'دیگر')", [
    other,
  ]);
  const scope = { type: 'business_unit' as const, id: input.unit };
  return {
    brandApprover: await createPerson(pool, issuer, {
      tenantId: input.tenant,
      role: 'brand_approver',
      businessUnitId: input.unit,
      scope,
    }),
    stranger: await createPerson(pool, issuer, { tenantId: other, role: 'ai_admin' }),
  };
}

function stackApp(pool: pg.Pool, issuer: Issuer, engine: Engine['flowable']) {
  const audit = createAuditStore(pool);
  return buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [
      aiRoutes({ pool, audit, activationGate: promptActivationGate, startEvalRun: startRun }),
      evalRoutes({ pool, audit }),
      tasksRoutes({ pool, audit, engine, hooks: { [RELEASE_CARD]: releaseHook } }),
    ],
  });
}

/** Runs the release's service-task jobs as apps/worker does, and the eval runner to idle. */
function workers(input: { pool: pg.Pool; tenant: string; bpm: Engine; standIn: string }) {
  const handlers = releaseStepHandlers({ db: input.pool, tenantId: input.tenant });
  const client = { url: input.standIn, token: async () => 'stand-in' };
  const runner: RunnerDeps = { pool: input.pool, api: client, gateway: client, leaseSeconds: 30 };
  const acquire = (topic: Topic, lockDuration?: string) =>
    input.bpm.jobs.acquire({
      topic,
      workerId: 'test',
      count: 1,
      ...(lockDuration ? { lockDuration } : {}),
    });
  /** Completes the next `topic` job (waiting up to ~60 s: timers and locks) with its handler. */
  const runJob = async (topic: Topic) => {
    for (let tries = 0; tries < 120; tries++) {
      const [job] = await acquire(topic);
      if (job) {
        const variables = await handlers[topic](job);
        await input.bpm.jobs.complete(job.id, 'test', variables);
        return variables;
      }
      await new Promise((done) => setTimeout(done, 500));
    }
    throw new Error(`no ${topic} job`);
  };
  const drain = async () => {
    for (let idle = 0; idle < 2;) idle = (await runnerStep(runner)) === 'idle' ? idle + 1 : 0;
  };
  return { handlers, acquire, runJob, drain };
}

export async function startReleaseStack() {
  const network = await new Network().start();
  const [started, bpm] = await Promise.all([startMigratedDatabase(8), startEngine(network)]);
  const pool = started.pool;
  const issuer = await createTestIssuer();
  const tenant = randomUUID();
  const seeded = await seedOrg(pool, issuer, tenant);
  const outsiders = await seedOutsiders(pool, issuer, { tenant, unit: seeded.unit });
  await bpm.flowable.deploy('ai-change', await toBpmnXml(aiChangeRelease));
  const standIn = await startStandIn();
  const settle = eventPump({ lavin: pool, bpm }, tenant, [
    ['task-projector', taskProjector({ [aiChangeRelease.key]: 'ai' })],
    ['ai-release-starter', startReleaseProcess(bpm.flowable)],
  ]);
  const app = await stackApp(pool, issuer, bpm.flowable);
  const stop = async () => {
    await app.close();
    await new Promise((resolve) => standIn.server.close(resolve));
    await Promise.all([pool.end(), bpm.data.end()]);
    await Promise.all([bpm.engine.stop(), started.database.container.stop()]);
    await bpm.database.stop();
    await network.stop();
  };
  const work = workers({ pool, tenant, bpm, standIn: standIn.url });
  return { pool, app, bpm, settle, tenant, issuer, ...seeded, outsiders, ...work, stop };
}
export type ReleaseStack = Awaited<ReturnType<typeof startReleaseStack>>;

type Json = Record<string, unknown>;
export type Card = {
  id: string;
  version: number;
  title: string;
  column_id: string;
  related?: Json;
};

/** The API as a person; the board's open cards (a cancelled monitoring card stays on the board). */
export function releaseApi(t: ReleaseStack) {
  const call = async (who: TestPerson, request: { method: 'GET' | 'POST'; url: string } & Json) => {
    const { method, url, payload, ifMatch } = request;
    const reply = await t.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { ...who.headers, ...(ifMatch ? { 'if-match': String(ifMatch) } : {}) },
      ...(payload ? { payload: payload as Json } : {}),
    });
    return { status: reply.statusCode, body: reply.json<Json>() };
  };
  const post = (who: TestPerson, url: string, payload: Json, ifMatch?: string) =>
    call(who, { method: 'POST', url, payload, ...(ifMatch ? { ifMatch } : {}) });
  // Flowable can create the user task in an async job after the pump went quiet (slow CI):
  // look again for up to 30 s before giving up.
  const openCard = async (who: TestPerson, releaseId: string, title: string) => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await t.settle();
      const board = await call(who, { method: 'GET', url: `/tasks/boards/${t.board.id}` });
      const { columns } = board.body as unknown as { columns: { tasks: Card[] }[] };
      const found = columns
        .flatMap((column) => column.tasks)
        .filter((card) => card.related?.['id'] === releaseId && card.title === title)
        .filter((card) => card.column_id === t.board.columns['awaiting'])
        .at(-1);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error(`no "${title}" card for ${releaseId}`);
  };
  const move = (who: TestPerson, card: Card, column: string, formData?: Json) =>
    post(who, `/tasks/${card.id}/transition`, {
      target_column_id: t.board.columns[column],
      expected_version: card.version,
      ...(formData ? { form_data: formData } : {}),
    });
  return { call, post, openCard, move };
}
