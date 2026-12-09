// Test stack of the publish integration test (T-324): the content approval stack (T-316) with the
// worker's Bale sender on its event pump, a Bot API stand-in for Bale that counts channel posts
// (and can hold them unanswered, for the AT-13 crash, or refuse one chat, for a dead letter of
// T-324b), a Bale account with verified `text` +
// `channel_post` and a Rubika account with `text` only, plus the HTTP helpers of the test.
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { botSendHandler, SEND_REQUESTED_EVENT } from '@lavin/channel-gateway';
import type { EventHandler } from '@lavin/events';
import { kekFromBytes, storeSecret, type Kek } from '@lavin/settings';
import type { TestPerson } from '@lavin/test-kit';
import { expect } from 'vitest';
import { publishDueContent, retryPublishCloses } from '../modules/content/index.ts';
import { startReviewStack } from './review.ts';

type Stack = Awaited<ReturnType<typeof startReviewStack>>;
export interface Card {
  id: string;
  title: string;
  version: number;
  column_id: string;
  related?: { type: string; id: string };
}
export interface Publication {
  id: string;
  status: string;
  method: string | null;
  provider_ref: string | null;
  bundle: { text: string; files: unknown[] } | null;
  task_id: string | null;
  evidence: { url: string | null; by: string } | null;
  error: string | null;
  publish_at: string | null;
  version: number;
}
type Request = {
  method: 'GET' | 'POST' | 'PATCH';
  url: string;
  payload?: object;
  ifMatch?: string;
};
const DAY = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();

/** Bot API stand-in: counts `sendMessage` calls; while `holding`, leaves them unanswered; refuses
 * the `refusing` chat. */
async function startBale(token: string) {
  const posts: { chat_id: string; text: string }[] = [];
  const held: ServerResponse[] = [];
  const state: { holding: boolean; refusing: string | null } = { holding: false, refusing: null };
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let raw = '';
    request.on('data', (chunk: Buffer) => (raw += chunk.toString()));
    request.on('end', () => {
      if (request.url !== `/bot${token}/sendMessage`)
        return response.writeHead(404).end(JSON.stringify({ ok: false, error_code: 404 }));
      const post = JSON.parse(raw) as { chat_id: string; text: string };
      if (post.chat_id === state.refusing) {
        const refusal = { ok: false, error_code: 400, description: 'Bad Request: chat not found' };
        return response.writeHead(400).end(JSON.stringify(refusal));
      }
      posts.push(post);
      if (state.holding) return held.push(response);
      const result = { message_id: 7000 + posts.length, date: 1, chat: { id: -100 } };
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(JSON.stringify({ ok: true, result }));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const close = () => {
    for (const response of held) response.destroy();
    server.close();
  };
  const postsTo = (chat: string) => posts.filter((post) => post.chat_id === chat);
  return { url, state, postsTo, close };
}

async function seedAccounts(stack: Stack, kek: Kek, token: string) {
  const accounts = { bale: randomUUID(), rubika: randomUUID() };
  const verified = { supported: true, verified_at: new Date().toISOString() };
  const insert = `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name,
      credential_ref, capabilities, status)
    SELECT $1, $2, $3, $4, $3, id, $5, 'active' FROM conf.secret_ref
     WHERE tenant_id = $2 AND name = $6`;
  const seeds = [
    [accounts.bale, 'bale', { text: verified, channel_post: verified }],
    [accounts.rubika, 'rubika', { text: verified }],
  ] as const;
  for (const [id, provider, capabilities] of seeds) {
    const name = `chnl.${provider}_news`;
    await storeSecret(stack.pool, kek, { tenantId: stack.tenant, name }, token);
    const values = [id, stack.tenant, provider, randomUUID(), capabilities, name];
    await stack.pool.query(insert, values);
  }
  return accounts;
}

function boardHelpers(stack: Stack) {
  const call = (who: TestPerson, request: Request) =>
    stack.app.inject({
      method: request.method,
      url: `/api/v1${request.url}`,
      headers: { ...who.headers, ...(request.ifMatch ? { 'if-match': request.ifMatch } : {}) },
      ...(request.payload ? { payload: request.payload } : {}),
    });
  const cards = async (who: TestPerson) => {
    const board = await call(who, { method: 'GET', url: `/tasks/boards/${stack.board.id}` });
    const { columns } = board.json() as { columns: { tasks: Card[] }[] };
    return columns.flatMap((column) => column.tasks);
  };
  /** The draft's card with that title still awaiting a decision. */
  const openCard = async (who: TestPerson, draftId: string, title: string) => {
    const awaiting = stack.board.columns['awaiting'];
    const found = (await cards(who)).find(
      (task) => task.related?.id === draftId && task.title === title && task.column_id === awaiting,
    );
    if (!found) throw new Error(`no "${title}" card for ${draftId}`);
    return found;
  };
  const move = (who: TestPerson, task: Card, column: string, formData?: object) =>
    call(who, {
      method: 'POST',
      url: `/tasks/${task.id}/transition`,
      payload: {
        target_column_id: stack.board.columns[column],
        expected_version: task.version,
        ...(formData ? { form_data: formData } : {}),
      },
    });
  return { call, cards, openCard, move };
}
type Board = ReturnType<typeof boardHelpers>;

/** Written, reviewed, approved and scheduled ten days ahead (marketing manager of unit A). */
async function scheduledDraft(stack: Stack, board: Board, input: { title: string; text: string }) {
  const { call, openCard, move } = board;
  const { creatorA, managerA, approverA } = stack.people;
  const blocks = [
    { type: 'heading', dir: 'rtl', text: input.title },
    { type: 'list', dir: 'rtl', text: 'یک\nدو' },
    { type: 'paragraph', dir: 'rtl', text: input.text },
  ];
  const payload = { brand_id: stack.brand, format: 'caption', title: input.title, blocks };
  const id = String(
    (await call(creatorA, { method: 'POST', url: '/drafts', payload })).json()['id'],
  );
  const submit = { method: 'POST', url: `/drafts/${id}/submit`, ifMatch: '"1"' } as const;
  expect((await call(creatorA, submit)).statusCode).toBe(202);
  const steps = [
    [managerA, 'بازبینی محتوا', 'reviewed', undefined],
    [approverA, 'تأیید برند و حقوقی', 'approved', undefined],
    [managerA, 'زمان‌بندی انتشار', 'scheduled', { publish_at: inDays(10) }],
  ] as const;
  for (const [who, title, column, form] of steps) {
    await stack.settle();
    expect((await move(who, await openCard(who, id, title), column, form)).statusCode).toBe(200);
  }
  await stack.settle();
  return id;
}

function publicationHelpers(stack: Stack, board: Board) {
  const { call } = board;
  const managerA = stack.people.managerA;
  const target = (who: TestPerson, draftId: string, payload: object) =>
    call(who, { method: 'POST', url: `/drafts/${draftId}/publications`, payload });
  const publications = async (draftId: string) => {
    const reply = await call(managerA, { method: 'GET', url: `/drafts/${draftId}/publications` });
    return reply.json()['items'] as Publication[];
  };
  const evidence = (who: TestPerson, id: string, payload: object) =>
    call(who, { method: 'POST', url: `/publications/${id}/evidence`, payload });
  /** Fake clock: the publication time has come. */
  const timeHasCome = (draftId: string) =>
    stack.pool.query(
      `UPDATE cntn.review SET publish_at = now() - interval '1 minute'
        WHERE draft_id = $1 AND status = 'scheduled'`,
      [draftId],
    );
  const review = async (draftId: string) => {
    const history = await call(managerA, { method: 'GET', url: `/drafts/${draftId}/reviews` });
    const items = history.json()['items'] as {
      status: string;
      steps: { step: string; outcome: string; actor_id: string }[];
    }[];
    return items[0];
  };
  return { target, publications, evidence, timeHasCome, review };
}

/** The worker's publish loops, a clock that moves on, and a consumer that gives up (T-324b). */
function jobHelpers(stack: Stack) {
  const deps = { pool: stack.pool, tenantId: stack.tenant, engine: stack.bpm.flowable };
  const job = () => publishDueContent(deps);
  const closes = () => retryPublishCloses(deps);
  /** Fake clock: the draft's publications last changed two minutes ago. */
  const minutesPass = (draftId: string) =>
    stack.pool.query(
      `UPDATE cntn.publication SET updated_at = now() - interval '2 minutes' WHERE draft_id = $1`,
      [draftId],
    );
  /** The gateway's consumer gave the publication's send up after its attempts (as on NATS). */
  const deadLetter = (publicationId: string, error: string) =>
    stack.pool.query(
      `INSERT INTO evnt.dead_letter (consumer, event_id, envelope, error)
       SELECT 'bale-send', o.id, to_jsonb(o) || jsonb_build_object('event_id', o.id), $2
         FROM evnt.outbox o WHERE o.aggregate_id = $1 AND o.event_type = $3`,
      [publicationId, error, SEND_REQUESTED_EVENT],
    );
  return { job, closes, minutesPass, deadLetter };
}

/** `consumers`: more consumers on the stack's event pump (T-325: the broadcast fan-out). */
export async function startPublishStack(
  consumers: [string, EventHandler][] = [],
  options: { ai?: boolean } = {},
) {
  const token = `${randomBytes(4).readUInt32BE()}:${randomBytes(20).toString('hex')}`;
  const kekBytes = randomBytes(32);
  const kek = kekFromBytes(kekBytes);
  const bale = await startBale(token);
  const holder: { stack?: Stack } = {};
  // The worker's Bale sender (subscribed to send requests only); the stack's pool exists only once
  // the stack is up.
  const sender: EventHandler = async (event, tx) => {
    if (event.event_type !== SEND_REQUESTED_EVENT) return;
    const pool = holder.stack?.pool;
    if (!pool) throw new Error('stack not started');
    return botSendHandler({ pool, kek, baseUrls: { bale: bale.url } }, 'bale')(event, tx);
  };
  const stack = await startReviewStack([['bale-send', sender], ...consumers], options);
  holder.stack = stack;
  const accounts = await seedAccounts(stack, kek, token);
  const board = boardHelpers(stack);
  const draft = (title: string, text: string) => scheduledDraft(stack, board, { title, text });
  const stop = async () => {
    bale.close();
    await stack.stop();
  };
  const child = { database: stack.database, kek: kekBytes.toString('base64'), baseUrl: bale.url };
  return {
    stack,
    bale,
    accounts,
    child,
    draft,
    ...board,
    ...publicationHelpers(stack, board),
    ...jobHelpers(stack),
    stop,
  };
}
