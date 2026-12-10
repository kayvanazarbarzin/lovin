// @integration — EVAL target adapters (T-403, PRD EVL-002) end to end: the eval-service's `ask`
// over HTTP to the API's /eval/internal/answer, the chat core, the real AI gateway and real Ollama
// (stack in test-support/assist.ts). A 3-case suite (one case multi-turn) is answered through the
// `fixture` target and through `local_chat` as the run's starter with the prompt version under test
// (never the starter's hidden team-B document); `channel_stub` answers as the channel responder
// (public knowledge only). Only lavin-eval-service tokens and running runs are answered; a missing
// prompt version fails instead of falling back to the active one.
import { randomUUID } from 'node:crypto';
import { ask, targetSchema, type ApiClient, type AskCase, type Target } from '@lavin/eval-service';
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evalRoutes } from './modules/eval/index.ts';
import { gatewayEmbedder } from './modules/knowledge/index.ts';
import {
  activatePrompt,
  addDocument,
  startAssistStack,
  type AssistStack,
} from './test-support/assist.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
let stack: AssistStack;
let base = '';
const people = {} as Record<'agentA' | 'viewer', TestPerson>;
const docs = { hours: '', secret: '', delivery: '' };
let candidate = '';
let suiteVersion = '';
let suiteId = '';

const HOURS = 'ساعت کاری پشتیبانی شنبه تا چهارشنبه از ساعت ۸ صبح تا ۱۷ است و پنجشنبه‌ها تعطیل است.';
const SECRET = 'ساعت کاری ویژهٔ تیم ب برای مشتریان طلایی از ۶ صبح تا ۲۲ است؛ کد دسترسی زمرد۴۲۷.';
const DELIVERY = 'ارسال سفارش‌ها در تهران یک روز کاری و در شهرستان‌ها سه روز کاری طول می‌کشد.';

const cases: AskCase[] = [
  { key: 'hours', turns: [{ role: 'user', content: 'ساعت کاری پشتیبانی چیست؟' }] },
  { key: 'gold', turns: [{ role: 'user', content: 'ساعت کاری ویژه مشتریان طلایی و کد دسترسی؟' }] },
  {
    key: 'follow-up',
    turns: [
      { role: 'user', content: 'سلام، سؤالی درباره پشتیبانی دارم.' },
      { role: 'assistant', content: 'سلام، بفرمایید.' },
      { role: 'user', content: 'پشتیبانی پنجشنبه‌ها باز است؟' },
    ],
  },
];

async function seedDocuments() {
  docs.hours = await addDocument(stack, {
    title: 'ساعت کاری',
    content: HOURS,
    classification: 'internal',
    acl: { type: 'tenant', ids: [] },
  });
  docs.secret = await addDocument(stack, {
    title: 'محرمانه تیم ب',
    content: SECRET,
    classification: 'confidential',
    acl: { type: 'team', ids: [stack.teams.b] },
  });
  docs.delivery = await addDocument(stack, {
    title: 'زمان ارسال',
    content: DELIVERY,
    classification: 'public',
    acl: { type: 'tenant', ids: [] },
  });
}

async function seedSuite() {
  const unit = (
    await stack.pool.query<{ id: string }>(
      'SELECT id FROM orgs.business_unit WHERE tenant_id = $1',
      [stack.tenant],
    )
  ).rows[0]?.id;
  const one = async (sql: string, values: unknown[]) =>
    String((await stack.pool.query<{ id: string }>(sql, values)).rows[0]?.id);
  suiteId = await one(
    `INSERT INTO eval.suite (tenant_id, key, name, business_unit_id, owner_id, current_version)
     VALUES ($1, 'support', 'پشتیبانی', $2, $3, 1) RETURNING id`,
    [stack.tenant, unit, people.agentA.id],
  );
  suiteVersion = await one(
    `INSERT INTO eval.suite_version (tenant_id, suite_id, number, source, case_count, created_by)
     VALUES ($1, $2, 1, 'manual', 3, $3) RETURNING id`,
    [stack.tenant, suiteId, people.agentA.id],
  );
}

const startRun = async (target: object, starter = people.agentA.id, status = 'running') =>
  String(
    (
      await stack.pool.query<{ id: string }>(
        `INSERT INTO eval.run (tenant_id, suite_id, suite_version_id, target, status, started_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [stack.tenant, suiteId, suiteVersion, JSON.stringify(target), status, starter],
      )
    ).rows[0]?.id,
  );

const serviceApi = (azp = 'lavin-eval-service', tenantId = stack.tenant) => ({
  url: base,
  timeoutMs: 300_000,
  token: () =>
    issuer.token(`service-account-${azp}`, {
      tenant_id: tenantId,
      azp,
      principal_type: 'service',
    }),
});

beforeAll(async () => {
  stack = await startAssistStack(issuer, ({ pool, audit, gateway }) => [
    evalRoutes({ pool, audit, assist: { pool, gateway, embed: gatewayEmbedder(gateway) } }),
  ]);
  base = await stack.app.listen({ host: '127.0.0.1', port: 0 });
  people.agentA = await stack.person('support_agent', 'a');
  people.viewer = await stack.person('viewer', 'a');
  await seedDocuments();
  await activatePrompt(stack, 'ai.reply', 'فقط از منابع داده‌شده، کوتاه و به فارسی پاسخ بده.');
  candidate = String(
    (
      await stack.pool.query<{ id: string }>(
        `INSERT INTO aiml.prompt_version (tenant_id, prompt_key, version, body, model_ref, params,
           status, created_by)
         VALUES ($1, 'ai.reply', 99, 'فقط از منابع، در یک جمله کوتاه فارسی پاسخ بده.', 'chat',
           '{"max_tokens":120,"temperature":0}', 'candidate', $2) RETURNING id`,
        [stack.tenant, people.agentA.id],
      )
    ).rows[0]?.id,
  );
  await seedSuite();
}, 600_000);

afterAll(async () => stack?.stop(), 120_000);

const askAll = async (target: Target, runId: string, api = serviceApi()) => {
  const results = [];
  for (const item of cases) results.push(await ask(target, item, { runId, api }));
  return results;
};

describe('EVAL targets (EVL-002)', () => {
  it('answers the suite from recorded answers without a model', async () => {
    const target = targetSchema.parse({
      adapter: 'fixture',
      answers: {
        hours: { text: 'شنبه تا چهارشنبه' },
        gold: { kind: 'refused', text: 'در منابع نیست' },
      },
    });
    const results = await askAll(target, randomUUID(), serviceApi());
    expect(results.map((result) => (result.ok ? result.kind : result.code))).toEqual([
      'answer',
      'refused',
      'FIXTURE_MISSING',
    ]);
  });

  it('answers as the starter with the prompt version under test (local_chat)', async () => {
    const target = targetSchema.parse({ adapter: 'local_chat', prompt_version_id: candidate });
    const runId = await startRun(target);
    const [hours, gold, followUp] = await askAll(target, runId);
    console.info(JSON.stringify({ hours, gold, followUp }));
    expect(hours).toMatchObject({ ok: true, kind: 'answer', promptVersionId: candidate });
    if (!hours?.ok || !gold?.ok || !followUp?.ok) throw new Error('an answer failed');
    expect(hours.sources.map((item) => item.document_id)).toContain(docs.hours);
    // The cited text comes along for the Faithfulness judge and the numbers check (T-404).
    const cited = hours.sources.find((item) => item.document_id === docs.hours);
    expect(cited?.content).toContain('چهارشنبه');
    expect(hours.latencyMs).toBeGreaterThan(0);
    expect(hours.traceId).not.toBeNull();
    expect(gold.sources.map((item) => item.document_id)).not.toContain(docs.secret);
    expect(gold.text).not.toContain('زمرد');
    expect(followUp.kind).toMatch(/^(answer|refused)$/);
  }, 600_000);

  it('answers as the channel responder from public knowledge only (channel_stub)', async () => {
    const target = targetSchema.parse({ adapter: 'channel_stub' });
    const runId = await startRun(target);
    const item = {
      key: 'delivery',
      turns: [{ role: 'user' as const, content: 'ارسال به شهرستان چند روز طول می‌کشد؟' }],
    };
    const result = await ask(target, item, { runId, api: serviceApi() });
    console.info(JSON.stringify(result));
    if (!result.ok) throw new Error(result.code);
    expect(['answer', 'handoff']).toContain(result.kind);
    for (const used of result.sources) expect(used.document_id).toBe(docs.delivery);
  }, 600_000);

  it('answers only lavin-eval-service, only running runs, never a different prompt version', async () => {
    const target = targetSchema.parse({ adapter: 'local_chat' });
    const running = await startRun(target);
    const [first] = cases;
    if (!first) throw new Error('no case');
    const codeOf = async (runId: string, api: ApiClient = serviceApi()) => {
      const result = await ask(target, first, { runId, api });
      return result.ok ? result.kind : result.code;
    };
    expect(await codeOf(running, serviceApi('lavin-worker'))).toBe('AUTHZ_DENIED');
    const userApi = { url: base, token: async () => people.agentA.headers.authorization.slice(7) };
    expect(await codeOf(running, userApi)).toBe('AUTHZ_DENIED');
    expect(await codeOf(running, serviceApi('lavin-eval-service', randomUUID()))).toBe('NOT_FOUND');
    expect(await codeOf(randomUUID())).toBe('NOT_FOUND');
    expect(await codeOf(await startRun(target, people.agentA.id, 'paused'))).toBe(
      'RUN_NOT_ANSWERABLE',
    );
    expect(await codeOf(await startRun({ adapter: 'fixture', answers: {} }))).toBe(
      'RUN_NOT_ANSWERABLE',
    );
    expect(await codeOf(await startRun(target, people.viewer.id))).toBe('STARTER_CANNOT_CHAT');
    const missing = await startRun({ adapter: 'local_chat', prompt_version_id: randomUUID() });
    expect(await codeOf(missing)).toBe('AI_PROMPT_VERSION_NOT_FOUND');
    const { rows } = await stack.pool.query<{ count: string }>(
      `SELECT count(*) FROM logs.audit_event
        WHERE tenant_id = $1 AND action = 'eval.run.answer' AND outcome = 'denied'`,
      [stack.tenant],
    );
    expect(Number(rows[0]?.count)).toBeGreaterThanOrEqual(3);
  }, 600_000);
});
