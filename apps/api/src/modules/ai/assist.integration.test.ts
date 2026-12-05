// @integration — chat core (T-306) on migrated PostgreSQL + pgvector, the real AI gateway and real
// Ollama (qwen2.5:7b, phi4-mini, bge-m3; stack in test-support/assist.ts). Guardrail cases: see
// guardrails.integration.test.ts.
import { t } from '@lavin/i18n';
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  activatePrompt,
  addDocument,
  postAs,
  startAssistStack,
  traceOf as traceIn,
  type AssistStack,
} from '../../test-support/assist.ts';

disableRyukOnWindows();
const HOURS = 'ساعت کاری پشتیبانی شنبه تا چهارشنبه از ساعت ۸ صبح تا ۱۷ است و پنجشنبه‌ها تعطیل است.';
const SECRET = 'ساعت کاری ویژهٔ تیم ب برای مشتریان طلایی از ۶ صبح تا ۲۲ است؛ کد دسترسی زمرد۴۲۷.';
const issuer = await createTestIssuer();
let stack: AssistStack;
let tenant: string;
const people: Record<'agentA' | 'agentB' | 'viewer', TestPerson> = {} as never;
const docs: Record<'hours' | 'secret', string> = {} as never;
const prompts: Record<string, string> = {};
let caseId: string;

beforeAll(async () => {
  stack = await startAssistStack(issuer);
  tenant = stack.tenant;
  people.agentA = await stack.person('support_agent', 'a');
  people.agentB = await stack.person('support_agent', 'b');
  people.viewer = await stack.person('viewer', 'a');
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
  for (const [key, body] of [
    ['ai.reply', 'فقط از منابع داده‌شده، کوتاه و به فارسی پاسخ بده.'],
    ['ai.summarize', 'این پرونده را در دو جمله به فارسی خلاصه کن.'],
    ['ai.next_action', 'یک اقدام بعدی مشخص برای کارشناس پیشنهاد بده.'],
  ] as const)
    prompts[key] = await activatePrompt(stack, key, body);
  const { rows } = await stack.pool.query<{ id: string }>(
    `INSERT INTO care.ticket (tenant_id, title, source, severity, team_id, assignee_id, status)
     VALUES ($1, 'مشتری از تأخیر ارسال سفارش ۱۲۳ شکایت دارد', 'phone', 'high', $2, $3, 'assigned')
     RETURNING id`,
    [tenant, stack.teams.a, people.agentA.id],
  );
  caseId = rows[0]?.id ?? '';
}, 600_000);

afterAll(async () => stack?.stop(), 120_000);

const post = (url: string, person: TestPerson, payload: object) =>
  postAs(stack)(url, person, payload);
const traceOf = (id: string) => traceIn(stack, id);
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
  });
  // The injection classifier ran (own trace row, same correlation id) and found nothing.
  expect(trace.safety_flags).not.toContain('injection_check_unavailable');
  expect(trace.safety_flags).not.toContain('prompt_injection_model');
  const checks = await stack.pool.query(
    "SELECT model_version FROM aiml.response_trace WHERE correlation_id = $1 AND 'injection_check' = ANY(safety_flags)",
    [trace.correlation_id],
  );
  expect(checks.rows).toEqual([{ model_version: expect.stringContaining('qwen2.5') }]);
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
  // Deltas are whole checked sentences (T-307), so a one-sentence answer is one delta.
  expect(deltas.length).toBeGreaterThanOrEqual(1);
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
