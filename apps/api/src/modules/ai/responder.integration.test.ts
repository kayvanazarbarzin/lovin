// @integration — AI first responder (T-309, AI-008) on migrated PostgreSQL + pgvector, the real AI
// gateway and real Ollama (stack in test-support/assist.ts). The channel is a stand-in webchat
// account: inbound messages enter through the channel gateway's `storeInbound` (AT-03 dedupe), the
// inbox router and the responder run through `handleOnce` (evnt.inbox dedupe), and what the AI sends
// is read from chnl.message and the `message.send.requested.v1` outbox rows.
import { randomBytes, randomUUID } from 'node:crypto';
import { storeInbound } from '@lavin/channel-gateway';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  activatePrompt,
  addDocument,
  startAssistStack,
  type AssistStack,
} from '../../test-support/assist.ts';
import { inboxRouter, inboxRoutes } from '../inbox/index.ts';
import { firstResponder } from './responder.ts';

disableRyukOnWindows();
const HOURS = 'ساعت کاری پشتیبانی شنبه تا چهارشنبه از ساعت ۸ صبح تا ۱۷ است و پنجشنبه‌ها تعطیل است.';
const issuer = await createTestIssuer();
let stack: AssistStack;
let supervisor: TestPerson;
let hoursDoc: string;
const accounts = { on: randomUUID(), off: randomUUID() };
let second = Math.floor(Date.now() / 1000) - 3600;

async function addAccount(id: string) {
  await stack.pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, status)
     VALUES ($1, $2, 'webchat', $3, 'وب‌چت', 'active')`,
    [id, stack.tenant, randomBytes(32).toString('base64url')],
  );
}

beforeAll(async () => {
  stack = await startAssistStack(issuer, ({ pool, audit }) => [inboxRoutes({ pool, audit })]);
  await syncDefinitions(stack.pool, CATALOG);
  supervisor = await stack.person('support_supervisor', 'a');
  hoursDoc = await addDocument(stack, {
    title: 'ساعت کاری',
    content: HOURS,
    classification: 'public',
    acl: { type: 'tenant', ids: [] },
  });
  await activatePrompt(stack, 'ai.reply', 'فقط از منابع داده‌شده، کوتاه و به فارسی پاسخ بده.');
  await activatePrompt(stack, 'ai.summarize', 'این گفتگو را در دو جمله به فارسی خلاصه کن.');
  for (const id of Object.values(accounts)) await addAccount(id);
  const value = {
    accounts: { [accounts.on]: { handoff_team_id: stack.teams.a } },
    handoff_keywords: ['اپراتور', 'کارشناس'],
    opt_out_keywords: ['ربات نمی‌خواهم'],
  };
  await stack.pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('ai.first_responder', $1, 'prod', $2, 1, 'active', $3)`,
    [stack.tenant, JSON.stringify(value), randomUUID()],
  );
}, 600_000);

afterAll(async () => stack?.stop(), 120_000);

const responder = () =>
  firstResponder({ pool: stack.pool, gateway: stackGateway(), embed: stack.embed });
function stackGateway() {
  const address = stack.gateway.server.address();
  if (!address || typeof address === 'string') throw new Error('gateway not listening');
  const token = () =>
    issuer.token('service-account-lavin-worker', {
      tenant_id: stack.tenant,
      azp: 'lavin-worker',
      principal_type: 'service',
    });
  return { url: `http://127.0.0.1:${address.port}`, token };
}

async function outboxEvent(type: string, aggregateId: string) {
  const { rows } = await stack.pool.query<EventEnvelope>(
    `SELECT id AS event_id, tenant_id, event_type, schema_version, aggregate_type, aggregate_id,
            aggregate_version::int, occurred_at, correlation_id, causation_id, actor, payload
       FROM evnt.outbox WHERE event_type = $1 AND aggregate_id::text = $2
      ORDER BY occurred_at DESC, id DESC LIMIT 1`,
    [type, aggregateId],
  );
  return rows[0];
}

/** One inbound message through the channel gateway and the inbox router; the routed event. */
async function inbound(
  text: string,
  input: { chatId: string; account?: string; externalId?: string },
) {
  const account = {
    id: input.account ?? accounts.on,
    tenantId: stack.tenant,
    provider: 'webchat' as const,
  };
  second += 1;
  const externalId = input.externalId ?? `webchat:${randomUUID()}`;
  const message = {
    chatId: input.chatId,
    externalId,
    senderId: null,
    text,
    attachments: [],
    date: second,
  };
  const stored = await storeInbound(stack.pool, account, message);
  const { rows } = await stack.pool.query<{ id: string; conversation_id: string }>(
    'SELECT id, conversation_id FROM chnl.message WHERE external_message_id = $1',
    [externalId],
  );
  const row = rows[0];
  if (!row) throw new Error('inbound message not stored');
  const received = await outboxEvent('message.received.v1', row.id);
  if (received)
    await handleOnce(
      { pool: stack.pool, consumer: 'inbox-router', handler: inboxRouter() },
      received,
    );
  const updated = await outboxEvent('inbox.conversation.updated.v1', row.conversation_id);
  if (!updated) throw new Error('conversation not routed');
  return { stored: stored.stored, conversationId: row.conversation_id, updated };
}

const respond = (event: EventEnvelope) =>
  handleOnce({ pool: stack.pool, consumer: 'ai-responder', handler: responder() }, event);

async function sent(conversationId: string) {
  const { rows } = await stack.pool.query<{
    direction: string;
    author_type: string;
    body: string;
    ai_trace_id: string | null;
  }>(
    `SELECT direction, author_type, body, ai_trace_id FROM chnl.message
      WHERE conversation_id = $1 AND direction <> 'in' ORDER BY created_at, id`,
    [conversationId],
  );
  return rows;
}

async function conversation(id: string) {
  const { rows } = await stack.pool.query<{
    handled_by: string;
    team_id: string | null;
    ai_stopped_at: Date | null;
    sla_due_at: Date | null;
  }>('SELECT handled_by, team_id, ai_stopped_at, sla_due_at FROM chnl.conversation WHERE id = $1', [
    id,
  ]);
  return rows[0];
}

const chat = randomUUID();
let conversationId = '';

it('question → one AI reply with citation, sent through the connector (AT-03 dedupe)', async () => {
  const externalId = `webchat:${randomUUID()}`;
  const first = await inbound('ساعت کاری پشتیبانی چیست؟', { chatId: chat, externalId });
  conversationId = first.conversationId;
  expect(await respond(first.updated)).toBe(true);
  // The same webhook again: stored once, no new event; the replayed event is deduplicated.
  const again = await inbound('ساعت کاری پشتیبانی چیست؟', { chatId: chat, externalId });
  expect(again.stored).toBe(false);
  expect(await respond(first.updated)).toBe(false);
  // Even past evnt.inbox (another consumer name), the derived send key keeps one reply.
  await handleOnce(
    { pool: stack.pool, consumer: 'ai-responder-replay', handler: responder() },
    first.updated,
  );
  const messages = await sent(conversationId);
  console.info(`AI reply: ${messages[0]?.body}`);
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({ direction: 'out', author_type: 'ai' });
  expect(messages[0]?.body).toMatch(/منابع:\n\[1\] ساعت کاری/);
  const trace = await stack.pool.query<{ citations: { document_id: string }[] }>(
    'SELECT citations FROM aiml.response_trace WHERE id = $1',
    [messages[0]?.ai_trace_id],
  );
  expect(trace.rows[0]?.citations.map((citation) => citation.document_id)).toContain(hoursDoc);
  const sends = await stack.pool.query(
    `SELECT o.payload FROM evnt.outbox o JOIN chnl.message m ON m.id::text = o.aggregate_id::text
      WHERE o.event_type = 'message.send.requested.v1' AND m.conversation_id = $1`,
    [conversationId],
  );
  expect(sends.rowCount).toBe(1);
  expect(sends.rows[0]?.payload).toMatchObject({ channel: 'webchat', chat_id: chat });
  expect(await conversation(conversationId)).toMatchObject({ handled_by: 'ai', sla_due_at: null });
}, 600_000);

it('"اپراتور" → handoff with summary the agent sees; later messages get no AI reply', async () => {
  const asked = await inbound('لطفاً با اپراتور صحبت کنم', { chatId: chat });
  await respond(asked.updated);
  const state = await conversation(conversationId);
  expect(state).toMatchObject({ handled_by: 'human', team_id: stack.teams.a });
  expect(state?.ai_stopped_at).not.toBeNull();
  expect(state?.sla_due_at).not.toBeNull();
  const view = await stack.app.inject({
    method: 'GET',
    url: `/api/v1/inbox/conversations/${conversationId}`,
    headers: supervisor.headers,
  });
  expect(view.statusCode).toBe(200);
  expect(view.json<{ ai_stopped_at: string | null }>().ai_stopped_at).toBe(
    state?.ai_stopped_at?.toISOString(),
  );
  const thread = await stack.app.inject({
    method: 'GET',
    url: `/api/v1/inbox/conversations/${conversationId}/messages`,
    headers: supervisor.headers,
  });
  expect(thread.statusCode).toBe(200);
  const items = thread.json<{ items: { direction: string; author_type: string; body: string }[] }>()
    .items;
  const note = items.find((item) => item.direction === 'note' && item.author_type === 'ai');
  console.info(`handoff note: ${note?.body}`);
  expect(note?.body).toContain('مشتری خواست با کارشناس صحبت کند');
  expect(note?.body).not.toContain('خلاصه آماده نشد');
  const before = (await sent(conversationId)).filter((m) => m.direction === 'out').length;
  const later = await inbound('سلام، هنوز منتظرم', { chatId: chat });
  await respond(later.updated);
  const after = (await sent(conversationId)).filter((m) => m.direction === 'out').length;
  expect(after).toBe(before);
}, 600_000);

it('AI off for the channel account → nothing is sent', async () => {
  const off = await inbound('ساعت کاری پشتیبانی چیست؟', {
    chatId: randomUUID(),
    account: accounts.off,
  });
  expect(await respond(off.updated)).toBe(true);
  expect(await sent(off.conversationId)).toHaveLength(0);
  expect(await conversation(off.conversationId)).toMatchObject({ handled_by: 'ai' });
}, 120_000);

it('opt-out is stored per contact: later turns go to a human without an AI answer', async () => {
  const visitor = randomUUID();
  const refused = await inbound('ربات نمی‌خواهم', { chatId: visitor });
  await respond(refused.updated);
  const consent = await stack.pool.query(
    `SELECT 1 FROM cust.consent WHERE tenant_id = $1 AND purpose = 'ai_processing'
        AND granted = false AND channel = 'webchat' AND address = $2`,
    [stack.tenant, visitor],
  );
  expect(consent.rowCount).toBe(1);
  // A person hands the conversation back to AI; the contact's opt-out still holds.
  const back = await stack.app.inject({
    method: 'POST',
    url: `/api/v1/inbox/conversations/${refused.conversationId}/takeover`,
    headers: supervisor.headers,
    payload: { handled_by: 'ai' },
  });
  expect(back.statusCode).toBe(200);
  const next = await inbound('ساعت کاری پشتیبانی چیست؟', { chatId: visitor });
  await respond(next.updated);
  const messages = await sent(refused.conversationId);
  expect(messages.filter((m) => m.author_type === 'ai' && m.direction === 'out')).toHaveLength(0);
  expect(await conversation(refused.conversationId)).toMatchObject({ handled_by: 'human' });
}, 600_000);
