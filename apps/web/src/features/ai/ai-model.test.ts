import { describe, expect, it } from 'vitest';
import type { ThreadMessage } from '../inbox/inbox-model.ts';
import { actionSummary, replyRequest, upsertAction, type ActionView } from './assist-model.ts';
import { applyEvent, historyOf, uniqueSources, type ChatTurn } from './chat-model.ts';
import { groupByKey, stepsFor, type PromptVersion } from './prompt-model.ts';
import { readEvents, takeEvents } from './sse.ts';

describe('SSE parsing', () => {
  it('splits complete events and keeps the unfinished tail', () => {
    const { events, rest } = takeEvents(
      'event: delta\ndata: {"text":"سلام"}\n\n: comment\n\nevent: done\r\ndata: {}\r\n\r\nevent: del',
    );
    expect(events).toEqual([
      { event: 'delta', data: '{"text":"سلام"}' },
      { event: 'done', data: '{}' },
    ]);
    expect(rest).toBe('event: del');
  });

  it('reads events split across chunks and multi-byte characters', async () => {
    const bytes = new TextEncoder().encode(
      'event: delta\ndata: {"text":"پاسخ"}\n\nevent: done\ndata: {}\n\n',
    );
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let index = 0; index < bytes.length; index += 7)
          controller.enqueue(bytes.slice(index, index + 7));
        controller.close();
      },
    });
    const seen: string[] = [];
    await readEvents(body, (event) => seen.push(`${event.event}:${event.data}`));
    expect(seen).toEqual(['delta:{"text":"پاسخ"}', 'done:{}']);
  });
});

describe('knowledge chat', () => {
  const citation = { chunk_id: 'c1', document_id: 'd1', doc_version: 1, title: 'سیاست بازگشت' };

  it('grows the answer with deltas and takes the sources from done', () => {
    let turn: ChatTurn = { role: 'assistant', content: '', citations: [], pending: true };
    turn = applyEvent(turn, { event: 'delta', data: '{"text":"مهلت "}' });
    turn = applyEvent(turn, { event: 'delta', data: '{"text":"هفت روز است."}' });
    turn = applyEvent(turn, { event: 'done', data: JSON.stringify({ citations: [citation] }) });
    expect(turn).toEqual({
      role: 'assistant',
      content: 'مهلت هفت روز است.',
      citations: [citation],
      pending: false,
    });
    expect(applyEvent(turn, { event: 'error', data: '{"code":"AI_GATEWAY_FAILED"}' }).failed).toBe(
      'AI_GATEWAY_FAILED',
    );
  });

  it('sends only finished turns as history, at most 20, and one link per document version', () => {
    const turns: ChatTurn[] = Array.from({ length: 24 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user',
      content: `پیام ${index}`,
      citations: [],
    }));
    turns.push({ role: 'assistant', content: 'خطا', citations: [], failed: 'ERROR' });
    turns.push({ role: 'assistant', content: 'نیمه', citations: [], pending: true });
    const history = historyOf(turns);
    expect(history).toHaveLength(20);
    expect(history.at(-1)).toEqual({ role: 'assistant', content: 'پیام 23' });
    expect(
      uniqueSources([citation, { ...citation, chunk_id: 'c2' }, { ...citation, doc_version: 2 }]),
    ).toHaveLength(2);
  });
});

const message = (
  author: ThreadMessage['author_type'],
  body: string,
  direction: ThreadMessage['direction'] = 'in',
) =>
  ({
    id: body,
    conversation_id: 'c',
    direction,
    author_type: author,
    author_id: null,
    subject: null,
    body,
    attachments: [],
    created_at: '',
    delivery: null,
  }) satisfies ThreadMessage;

describe('assist panel', () => {
  it('answers the customer’s last message with the earlier turns as history (notes left out)', () => {
    const request = replyRequest([
      message('contact', 'سلام'),
      message('agent', 'سلام، بفرمایید', 'out'),
      message('agent', 'یادداشت داخلی', 'note'),
      message('contact', 'مهلت مرجوعی چند روز است؟'),
      message('agent', 'بررسی می‌کنم', 'out'),
    ]);
    expect(request).toEqual({
      question: 'مهلت مرجوعی چند روز است؟',
      history: [
        { role: 'user', content: 'سلام' },
        { role: 'assistant', content: 'سلام، بفرمایید' },
      ],
    });
    expect(replyRequest([message('agent', 'سلام', 'out')])).toBeNull();
  });

  it('keeps one copy per action and shows what it would create', () => {
    const action: ActionView = {
      id: 'a1',
      tool: 'create_task',
      status: 'pending',
      trace_id: null,
      result_status: null,
      result: null,
      created_at: '',
      decided_at: null,
      request: { method: 'POST', path: '/tasks', body: { title: 'پیگیری سفارش' } },
    };
    const other = { ...action, id: 'a2' };
    const list = upsertAction(upsertAction([], action), other);
    expect(list.map((item) => item.id)).toEqual(['a2', 'a1']);
    const done = upsertAction(list, { ...action, status: 'done' });
    expect(done.map((item) => `${item.id}:${item.status}`)).toEqual(['a2:pending', 'a1:done']);
    expect(actionSummary(action)).toBe('پیگیری سفارش');
  });
});

describe('prompt registry page', () => {
  const version = (
    key: string,
    number: number,
    status: PromptVersion['status'],
    approved = false,
  ): PromptVersion => ({
    id: `${key}-${number}`,
    key,
    version: number,
    status,
    model_ref: 'chat',
    params: {},
    eval_run_id: null,
    created_by: 'u1',
    approved_by: approved ? 'u2' : null,
    created_at: '',
  });

  it('groups versions per key, newest first', () => {
    const groups = groupByKey([
      version('ai.reply', 1, 'retired'),
      version('ai.agent', 1, 'active'),
      version('ai.reply', 2, 'active'),
    ]);
    expect(
      groups.map(([key, list]) => `${key}:${list.map((item) => item.version).join(',')}`),
    ).toEqual(['ai.agent:1', 'ai.reply:2,1']);
  });

  it('offers the steps each state allows to the caller’s grants', () => {
    const both = { canEdit: true, canPublish: true };
    expect(stepsFor(version('k', 1, 'draft'), both)).toEqual(['save', 'submit', 'delete']);
    expect(stepsFor(version('k', 1, 'draft'), { canEdit: false, canPublish: true })).toEqual([]);
    expect(stepsFor(version('k', 1, 'candidate'), both)).toEqual(['activate']);
    expect(stepsFor(version('k', 1, 'candidate'), { canEdit: true, canPublish: false })).toEqual(
      [],
    );
    expect(stepsFor(version('k', 1, 'retired', true), both)).toEqual(['rollback']);
    expect(stepsFor(version('k', 1, 'active', true), both)).toEqual([]);
  });
});
