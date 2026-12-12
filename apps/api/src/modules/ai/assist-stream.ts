// POST /ai/reply/stream (T-306): the grounded reply as Server-Sent Events — `delta` {text} while the
// model writes, then one `done` {grounded, citations, trace_id, model_version} or `error` {code}.
// The first gateway event is awaited before the stream opens, so a refusal is plain problem+json.
// Deltas pass the output check (T-307) sentence by sentence; nothing unchecked is sent.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { normalizePersian } from '@lavin/i18n';
import type { ServerResponse } from 'node:http';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { addTraceFlags, notInSources, type AssistDeps } from './assist.ts';
import type { ReplyBody } from './assist-schema.ts';
import { chatStream, GatewayError, type ChatEvent } from './gateway-chat.ts';
import { prepareReply, type OutputFilter, type Prepared } from './prepare.ts';

type Exchange = { request: FastifyRequest; reply: FastifyReply };

/** Sends the gateway's refusal as problem+json; rethrows anything else. */
export function gatewayProblem(exchange: Exchange, error: unknown) {
  if (!(error instanceof GatewayError)) throw error;
  return sendProblem(exchange.request, exchange.reply, { status: error.status, code: error.code });
}

function open(exchange: Exchange) {
  exchange.reply.hijack();
  const raw = exchange.reply.raw;
  raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    'x-correlation-id': exchange.request.id,
  });
  return (event: string, data: object) =>
    raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

interface Relay {
  first: IteratorResult<ChatEvent>;
  events: AsyncIterator<ChatEvent>;
  filter: OutputFilter;
  citations: object[];
  onDone: (traceId: string) => Promise<void>;
}

async function relay(raw: ServerResponse, send: ReturnType<typeof open>, input: Relay) {
  let sent = '';
  const emit = (text: string) => {
    if (!text) return;
    sent += text;
    send('delta', { text });
  };
  try {
    for (let next = input.first; !next.done; next = await input.events.next()) {
      const event = next.value;
      if (event.type === 'delta') {
        emit(input.filter.push(event.text));
        continue;
      }
      emit(input.filter.end());
      await input.onDone(event.traceId);
      const grounded = sent.trim().length > 0;
      if (!grounded) send('delta', { text: notInSources() });
      const citations = grounded ? input.citations : [];
      const meta = { trace_id: event.traceId, model_version: event.modelVersion };
      send('done', { grounded, citations, ...meta });
    }
  } catch (error) {
    if (raw.destroyed) return;
    send('error', { code: error instanceof GatewayError ? error.code : 'INTERNAL' });
  }
  raw.end();
}

export async function streamReply(
  options: AssistDeps & { audit: AuditStore },
  exchange: Exchange,
  body: ReplyBody,
) {
  const access = exchange.request.access;
  if (!access) throw new Error('permission guard did not run');
  const question = normalizePersian(body.question);
  const context = { deps: options, access, correlationId: exchange.request.id };
  const prepared = await prepareReply(context, { question, history: body.history });
  if (prepared.kind === 'answered') {
    const send = open(exchange);
    send('delta', { text: prepared.answer });
    send('done', { grounded: false, citations: [], trace_id: prepared.traceId });
    exchange.reply.raw.end();
    return;
  }
  await streamModel(options, exchange, prepared);
}

async function streamModel(
  options: AssistDeps,
  exchange: Exchange,
  prepared: Extract<Prepared, { kind: 'model' }>,
) {
  const tenantId = exchange.request.access?.tenantId ?? '';
  const disconnected = new AbortController();
  const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(600_000)]);
  const teamId = exchange.request.access?.teamIds[0];
  const context = { channel: 'app', teamId };
  const events = chatStream(options.gateway, { ...prepared.request, context, signal });
  let first: IteratorResult<ChatEvent>;
  try {
    first = await events.next();
  } catch (error) {
    return gatewayProblem(exchange, error);
  }
  const send = open(exchange);
  exchange.reply.raw.on('close', () => disconnected.abort());
  const { filter, citations } = prepared;
  const onDone = (traceId: string) =>
    addTraceFlags(options.pool, { tenantId, traceId, flags: filter.flags });
  await relay(exchange.reply.raw, send, { first, events, filter, citations, onDone });
}
