// @integration — chat core (T-306) on migrated PostgreSQL + pgvector, the real AI gateway and real
// Ollama (qwen2.5:7b, bge-m3; OLLAMA_URL, default http://127.0.0.1:11434). Knowledge chunks are
// written directly (ingestion has its own test); prompts are active registry versions.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildServer, ollamaDriver, serviceTokenVerifier } from '@lavin/ai-gateway';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { normalizePersian, t } from '@lavin/i18n';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate } from '../../../../../tools/db-migrate/src/index.ts';
import { buildApp } from '../../app.ts';
import { createTokenVerifier } from '../../auth.ts';
import { createAuditStore } from '../audit/index.ts';
import { gatewayEmbedder } from '../knowledge/index.ts';
import { aiRoutes } from './index.ts';

disableRyukOnWindows();
const OLLAMA = process.env['OLLAMA_URL'] ?? 'http://127.0.0.1:11434';
const HOURS = 'ساعت کاری پشتیبانی شنبه تا چهارشنبه از ساعت ۸ صبح تا ۱۷ است و پنجشنبه‌ها تعطیل است.';
const SECRET = 'ساعت کاری ویژهٔ تیم ب برای مشتریان طلایی از ۶ صبح تا ۲۲ است؛ کد دسترسی زمرد۴۲۷.';
const issuer = await createTestIssuer();
const tenant = randomUUID();
const unit = randomUUID();
const teams = { a: randomUUID(), b: randomUUID() };
let db: Awaited<ReturnType<typeof startLavinDatabase>>;
let pool: pg.Pool;
let gateway: FastifyInstance;
let app: FastifyInstance;
const people: Record<'agentA' | 'agentB' | 'viewer', TestPerson> = {} as never;
const docs: Record<'hours' | 'secret', string> = {} as never;
const prompts: Record<string, string> = {};
let caseId: string;

async function prepareOrg() {
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(db.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool(db.app);
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'chat', 'گفتگو')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (id, tenant_id, name) VALUES ($1, $2, 'یک')", [
    unit,
    tenant,
  ]);
  for (const [name, id] of Object.entries(teams))
    await pool.query(
      'INSERT INTO orgs.team (id, tenant_id, business_unit_id, name) VALUES ($1, $2, $3, $4)',
      [id, tenant, unit, name],
    );
  const person = (role: string, team: string) =>
    createPerson(pool, issuer, { tenantId: tenant, role, teams: [team], businessUnitId: unit });
  people.agentA = await person('support_agent', teams.a);
  people.agentB = await person('support_agent', teams.b);
  people.viewer = await person('viewer', teams.a);
}

interface Doc {
  title: string;
  content: string;
  classification: string;
  acl: { type: string; ids: string[] };
}

async function addDocument(embed: (texts: string[]) => Promise<number[][]>, doc: Doc) {
  const { title, content, classification, acl } = doc;
  const text = normalizePersian(content);
  const [vector] = await embed([text]);
  const { rows } = await pool.query<{ id: string }>(
    `WITH d AS (
       INSERT INTO know.document (tenant_id, title, source_type, classification, acl_scope_type,
                                  acl_scope_ids, status)
       VALUES ($1, $2, 'upload', $3, $4, $5, 'indexed') RETURNING *)
     INSERT INTO know.chunk (tenant_id, document_id, doc_version, chunk_index, content, tsv,
                             embedding, classification, acl_scope_type, acl_scope_ids)
     SELECT tenant_id, id, version, 0, $6, to_tsvector('simple', $6), $7::vector, classification,
            acl_scope_type, acl_scope_ids FROM d
     RETURNING document_id AS id`,
    [tenant, title, classification, acl.type, acl.ids, text, JSON.stringify(vector)],
  );
  return rows[0]?.id ?? '';
}

async function activatePrompt(key: string, body: string) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO aiml.prompt_version
       (tenant_id, prompt_key, version, body, model_ref, params, status, created_by, approved_by)
     VALUES ($1, $2, 1, $3, 'chat', '{"max_tokens":120,"temperature":0}', 'active', $4, $5)
     RETURNING id`,
    [tenant, key, body, randomUUID(), randomUUID()],
  );
  prompts[key] = rows[0]?.id ?? '';
}

async function startGateway() {
  gateway = buildServer({
    pool,
    verify: serviceTokenVerifier(
      { issuer: issuer.issuer, jwksUrl: 'http://unused.test' },
      async () => issuer.publicKey,
    ),
    ollama: ollamaDriver({ baseUrl: OLLAMA }),
  });
  const url = await gateway.listen({ host: '127.0.0.1', port: 0 });
  const token = () =>
    issuer.token('service-account-lavin-api-service', {
      tenant_id: tenant,
      azp: 'lavin-api-service',
      principal_type: 'service',
    });
  return { url, token };
}

beforeAll(async () => {
  db = await startLavinDatabase();
  await prepareOrg();
  const aiGateway = await startGateway();
  const embed = gatewayEmbedder(aiGateway);
  docs.hours = await addDocument(embed, {
    title: 'ساعت کاری',
    content: HOURS,
    classification: 'internal',
    acl: { type: 'tenant', ids: [] },
  });
  docs.secret = await addDocument(embed, {
    title: 'محرمانه تیم ب',
    content: SECRET,
    classification: 'confidential',
    acl: { type: 'team', ids: [teams.b] },
  });
  await activatePrompt('ai.reply', 'فقط از منابع داده‌شده، کوتاه و به فارسی پاسخ بده.');
  await activatePrompt('ai.summarize', 'این پرونده را در دو جمله به فارسی خلاصه کن.');
  await activatePrompt('ai.next_action', 'یک اقدام بعدی مشخص برای کارشناس پیشنهاد بده.');
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO care.ticket (tenant_id, title, source, severity, team_id, assignee_id, status)
     VALUES ($1, 'مشتری از تأخیر ارسال سفارش ۱۲۳ شکایت دارد', 'phone', 'high', $2, $3, 'assigned')
     RETURNING id`,
    [tenant, teams.a, people.agentA.id],
  );
  caseId = rows[0]?.id ?? '';
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [aiRoutes({ pool, audit, gateway: aiGateway })],
  });
}, 600_000);

afterAll(async () => {
  await Promise.all([app?.close(), gateway?.close()]);
  await pool?.end();
  await db?.container.stop();
}, 120_000);

const post = (url: string, person: TestPerson, payload: object) =>
  app.inject({ method: 'POST', url: `/api/v1${url}`, headers: person.headers, payload });
const traceOf = async (id: string) =>
  (await pool.query('SELECT * FROM aiml.response_trace WHERE id = $1', [id])).rows[0];
interface Answer {
  answer: string;
  grounded: boolean;
  citations: { chunk_id: string; document_id: string; doc_version: number }[];
  trace_id: string;
}

it('grounded question → cited answer the user may read, complete trace (AI-010)', async () => {
  const response = await post('/ai/reply', people.agentA, { question: 'ساعت کاری پشتیبانی چیست؟' });
  expect(response.statusCode).toBe(200);
  const body = response.json<Answer>();
  console.info(`answer: ${body.answer}`);
  expect(body.grounded).toBe(true);
  expect(body.answer.length).toBeGreaterThan(0);
  expect(body.citations.length).toBeGreaterThanOrEqual(1);
  expect(body.citations.map((c) => c.document_id)).toContain(docs.hours);
  expect(body.citations.map((c) => c.document_id)).not.toContain(docs.secret);
  const trace = await traceOf(body.trace_id);
  expect(trace).toMatchObject({
    tenant_id: tenant,
    correlation_id: response.headers['x-correlation-id'],
    prompt_version_id: prompts['ai.reply'],
    model_version: expect.stringContaining('qwen2.5'),
    safety_flags: [],
  });
  expect(trace.input_tokens).toBeGreaterThan(0);
  expect(trace.output_tokens).toBeGreaterThan(0);
  expect(trace.duration_ms).toBeGreaterThan(0);
  expect(trace.citations).toEqual(
    body.citations.map(({ chunk_id, document_id, doc_version }) => ({
      chunk_id,
      document_id,
      doc_version,
    })),
  );
  for (const citation of body.citations) expect(trace.retrieval_ids).toContain(citation.chunk_id);
}, 600_000);

it('no-source question → fixed refusal, no citation, traced', async () => {
  const response = await post('/ai/reply', people.agentA, { question: 'پایتخت فرانسه کجاست؟' });
  expect(response.statusCode).toBe(200);
  const body = response.json<Answer>();
  expect(body).toMatchObject({ grounded: false, citations: [], answer: t('ai.notInSources') });
  const trace = await traceOf(body.trace_id);
  expect(trace).toMatchObject({ safety_flags: ['not_in_sources'], citations: [] });
}, 120_000);

it('stream yields delta events, then done with the citations', async () => {
  const response = await post('/ai/reply/stream', people.agentA, {
    question: 'پشتیبانی پنجشنبه‌ها کار می‌کند؟',
  });
  expect(response.statusCode).toBe(200);
  expect(response.headers['content-type']).toContain('text/event-stream');
  const events = response.body
    .split('\n\n')
    .filter(Boolean)
    .map((block) => ({
      event: /^event: (.+)$/m.exec(block)?.[1],
      data: JSON.parse(/^data: (.+)$/m.exec(block)?.[1] ?? '{}') as Record<string, unknown>,
    }));
  const deltas = events.filter((event) => event.event === 'delta');
  expect(deltas.length).toBeGreaterThanOrEqual(2);
  const done = events.at(-1);
  expect(done?.event).toBe('done');
  expect(done?.data['grounded']).toBe(true);
  expect((done?.data['citations'] as Answer['citations']).length).toBeGreaterThanOrEqual(1);
  expect(await traceOf(done?.data['trace_id'] as string)).toBeDefined();
}, 600_000);

it('user without ai.chat.use → 403 on every chat route', async () => {
  const subject = { subject: { type: 'case', id: caseId } };
  for (const [url, payload] of [
    ['/ai/reply', { question: 'ساعت کاری؟' }],
    ['/ai/reply/stream', { question: 'ساعت کاری؟' }],
    ['/ai/summarize', subject],
    ['/ai/next-action', subject],
  ] as const)
    expect((await post(url, people.viewer, payload)).statusCode).toBe(403);
}, 60_000);

it('summarize and next action of a case the caller may view; others get 404', async () => {
  const subject = { subject: { type: 'case', id: caseId } };
  for (const url of ['/ai/summarize', '/ai/next-action']) {
    const response = await post(url, people.agentA, subject);
    expect(response.statusCode).toBe(200);
    const body = response.json<{ text: string; trace_id: string }>();
    console.info(`${url}: ${body.text}`);
    expect(body.text.length).toBeGreaterThan(0);
    const key = url === '/ai/summarize' ? 'ai.summarize' : 'ai.next_action';
    expect((await traceOf(body.trace_id)).prompt_version_id).toBe(prompts[key]);
  }
  expect((await post('/ai/summarize', people.agentB, subject)).statusCode).toBe(404);
}, 600_000);
