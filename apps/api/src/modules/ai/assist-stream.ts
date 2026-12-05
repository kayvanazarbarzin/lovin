// POST /ai/reply/stream (T-306): the grounded reply as Server-Sent Events — `delta` {text} while the
// model writes, then one `done` {grounded, citations, trace_id, model_version} or `error` {code}.
// The first gateway event is awaited before the stream opens, so a refusal is plain problem+json.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { normalizePersian } from '@lavin/i18n';
import type { ServerResponse } from 'node:http';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import {
  citationsOf,
  ground,
  notInSources,
  replyRequest,
  traceRefusal,
  type AssistDeps,
} from './assist.ts';
import type { ReplyBody } from './assist-schema.ts';
import { chatStream, GatewayError, type ChatEvent } from './gateway-chat.ts';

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

async function relay(
  raw: ServerResponse,
  send: ReturnType<typeof open>,
  input: { first: IteratorResult<ChatEvent>; events: AsyncIterator<ChatEvent>; done: object },
) {
  try {
    for (let next = input.first; !next.done; next = await input.events.next()) {
      const event = next.value;
      if (event.type === 'delta') send('delta', { text: event.text });
      else
        send('done', { ...input.done, trace_id: event.traceId, model_version: event.modelVersion });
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
  const grounding = await ground(options, access, question);
  const correlationId = exchange.request.id;
  if (grounding.sources.length === 0) {
    const input = { tenantId: access.tenantId, correlationId, ...grounding };
    const traceId = await traceRefusal(options.pool, input);
    const send = open(exchange);
    send('delta', { text: notInSources() });
    send('done', { grounded: false, citations: [], trace_id: traceId });
    exchange.reply.raw.end();
    return;
  }
  const disconnected = new AbortController();
  const request = replyRequest(grounding, { question, history: body.history, correlationId });
  const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(600_000)]);
  const events = chatStream(options.gateway, { ...request, signal });
  let first: IteratorResult<ChatEvent>;
  try {
    first = await events.next();
  } catch (error) {
    return gatewayProblem(exchange, error);
  }
  const send = open(exchange);
  exchange.reply.raw.on('close', () => disconnected.abort());
  const done = { grounded: true, citations: citationsOf(grounding.sources) };
  await relay(exchange.reply.raw, send, { first, events, done });
}
