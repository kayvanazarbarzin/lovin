// AI gateway HTTP API (ADR-004 §1). Service tokens only. `POST /v1/chat` streams Server-Sent
// Events (`delta`, then `done` or `error`); `/v1/embed` and `/v1/rerank` (vectors.ts) and
// `/v1/transcribe` (transcribe.ts, T-517) and the voice bot's `/v1/voice/calls` (voice-calls.ts, T-558)
// answer JSON. Every successful model call writes one aiml.response_trace row with the caller's
// correlation id.
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  activePrompt,
  enginesReady,
  keepExchange,
  promptVersion,
  resolveModel,
  writeTrace,
  type TraceEntry,
} from './gateway.ts';
import { UpstreamError, type ChatEvent } from './provider.ts';
import { problem, upstreamSignal, usageJson } from './reply.ts';
import type { ServerOptions } from './options.ts';
import { registerTranscribe } from './transcribe.ts';
import { embed, rerank } from './vectors.ts';
import { registerVoiceCalls } from './voice-calls.ts';

export type { ServerOptions } from './options.ts';

const message = z.strictObject({
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string().max(100_000),
});
const citation = z.strictObject({
  chunk_id: z.uuid(),
  document_id: z.uuid(),
  doc_version: z.int().min(1),
});
const chatBody = z
  .strictObject({
    purpose: z.enum(['chat', 'fast', 'judge']).default('chat'),
    /** A registered prompt: its active version leads the messages and picks the purpose. */
    prompt_key: z
      .string()
      .regex(/^[a-z][a-z0-9_.-]{1,79}$/)
      .optional(),
    /** A given version of `prompt_key` instead of the active one: an EVAL run's version under test. */
    prompt_version_id: z.uuid().optional(),
    messages: z.array(message).min(1).max(100),
    temperature: z.number().min(0).max(2).optional(),
    max_tokens: z.int().min(1).max(8192).optional(),
    /** What the caller fed the model (RAG), stored on the trace row as given (AI-010). */
    trace: z
      .strictObject({
        retrieval_ids: z.array(z.uuid()).max(50).default([]),
        citations: z.array(citation).max(50).default([]),
        safety_flags: z
          .array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/))
          .max(20)
          .default([]),
      })
      .optional(),
    /** A production call (T-524): where the answer goes; such calls may be sampled for EVAL. */
    context: z
      .strictObject({
        channel: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
        team_id: z.uuid().optional(),
      })
      .optional(),
  })
  .refine(
    (body) => !body.prompt_version_id || body.prompt_key,
    'prompt_version_id needs prompt_key',
  );
type ChatBody = z.infer<typeof chatBody>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function buildServer(options: ServerOptions) {
  const app = Fastify({
    logger: false,
    bodyLimit: 2 * 1024 * 1024,
    genReqId: (request) => {
      const incoming = request.headers['x-correlation-id'];
      return typeof incoming === 'string' && UUID.test(incoming) ? incoming : randomUUID();
    },
  });
  app.addHook('onRequest', (request, reply) => authenticate(options, request, reply));
  app.get('/health/live', async () => ({ status: 'ok', version: options.version ?? null }));
  app.get('/health/ready', (_request, reply) => readiness(options, reply));
  app.post('/v1/chat', (request, reply) => chat(options, request, reply));
  app.post('/v1/embed', (request, reply) => embed(options, request, reply));
  app.post('/v1/rerank', (request, reply) => rerank(options, request, reply));
  registerTranscribe(app, options);
  registerVoiceCalls(app, options);
  app.setErrorHandler(async (error, _request, reply) => {
    if (error instanceof UpstreamError) return problem(reply, 502, 'UPSTREAM_FAILED');
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 400) return problem(reply, 400, 'INVALID_REQUEST');
    if (status === 415) return problem(reply, 415, 'UNSUPPORTED_MEDIA_TYPE');
    options.onError?.(error);
    return problem(reply, 500, 'INTERNAL');
  });
  return app;
}

/** Every route but health needs a service token; its tenant and client go on the request. */
async function authenticate(options: ServerOptions, request: FastifyRequest, reply: FastifyReply) {
  reply.header('x-correlation-id', request.id);
  if (request.url.startsWith('/health/')) return;
  const verified = await options.verify(request.headers.authorization);
  if (verified.ok) {
    request.tenantId = verified.principal.tenantId;
    request.clientId = verified.principal.clientId;
    return;
  }
  const status = { invalid: 401, forbidden: 403, unavailable: 503 }[verified.reason];
  return problem(
    reply,
    status,
    verified.reason === 'unavailable' ? 'AUTHN_UNAVAILABLE' : 'AUTHN_FAILED',
  );
}

declare module 'fastify' {
  interface FastifyRequest {
    tenantId: string;
    clientId: string;
  }
}

/** Readiness of the local model engines (T-412): the worker's provider-health metric reads it. */
async function readiness(options: ServerOptions, reply: FastifyReply) {
  const ready = await enginesReady(options);
  return reply.code(ready ? 200 : 503).send({ status: ready ? 'ok' : 'unavailable' });
}

/** Applies the named prompt's active (or given) version: system message, purpose, default params. */
async function withPrompt(options: ServerOptions, tenantId: string, data: ChatBody) {
  if (!data.prompt_key) return { ...data, promptVersionId: undefined };
  const prompt = data.prompt_version_id
    ? await promptVersion(options.pool, {
        tenantId,
        key: data.prompt_key,
        id: data.prompt_version_id,
      })
    : await activePrompt(options.pool, tenantId, data.prompt_key);
  if (!prompt) return undefined;
  return {
    ...data,
    purpose: prompt.purpose,
    messages: [{ role: 'system' as const, content: prompt.body }, ...data.messages],
    temperature: data.temperature ?? prompt.params.temperature,
    max_tokens: data.max_tokens ?? prompt.params.max_tokens,
    promptVersionId: prompt.id,
  };
}

const missingPrompt = (data: ChatBody) =>
  data.prompt_version_id ? 'PROMPT_VERSION_NOT_FOUND' : 'PROMPT_NOT_ACTIVE';

async function chat(options: ServerOptions, request: FastifyRequest, reply: FastifyReply) {
  const body = chatBody.safeParse(request.body);
  if (!body.success) return problem(reply, 400, 'INVALID_REQUEST');
  const input = await withPrompt(options, request.tenantId, body.data);
  if (!input) return problem(reply, 404, missingPrompt(body.data));
  const resolved = await resolveModel(options, request.tenantId, input.purpose);
  if (!resolved.ok)
    return problem(reply, resolved.status, resolved.code, { reason: resolved.reason });
  const started = performance.now();
  const disconnected = new AbortController();
  const events = resolved.provider
    .chat({
      model: resolved.model,
      messages: input.messages,
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.max_tokens !== undefined ? { maxTokens: input.max_tokens } : {}),
      signal: AbortSignal.any([upstreamSignal(options), disconnected.signal]),
    })
    [Symbol.asyncIterator]();
  // The first event is awaited before the stream opens, so a dead runtime is a plain 502.
  const first = await events.next();
  reply.hijack();
  reply.raw.on('close', () => disconnected.abort());
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    'x-correlation-id': request.id,
  });
  const context = {
    tenantId: request.tenantId,
    correlationId: request.id,
    started,
    ...(input.promptVersionId ? { promptVersionId: input.promptVersionId } : {}),
    ...(input.trace ? { rag: input.trace } : {}),
    ...productionOf(input),
  };
  await pipeEvents(options, reply.raw, context, { first, events });
}

/** The trace fields of a production call: prompt key, channel, team and the last user question. */
function productionOf(input: Pick<ChatBody, 'prompt_key' | 'context' | 'messages'>) {
  if (!input.context) return {};
  const question = input.messages.findLast((message) => message.role === 'user')?.content ?? '';
  const { channel, team_id: teamId } = input.context;
  return {
    ...(input.prompt_key ? { purpose: input.prompt_key } : {}),
    production: { channel, teamId },
    question,
  };
}

type PipeContext = Omit<TraceEntry, 'usage' | 'durationMs'> & {
  started: number;
  question?: string;
};

/** Writes SSE events; the trace row is written when the runtime reports its usage. */
async function pipeEvents(
  options: ServerOptions,
  raw: ServerResponse,
  context: PipeContext,
  stream: { first: IteratorResult<ChatEvent>; events: AsyncIterator<ChatEvent> },
) {
  const send = (event: string, data: object) =>
    raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  let answer = '';
  try {
    for (let next = stream.first; !next.done; next = await stream.events.next()) {
      const event = next.value;
      if (event.type === 'delta') {
        answer += event.text;
        send('delta', { text: event.text });
        continue;
      }
      const durationMs = performance.now() - context.started;
      const { question, ...entry } = context;
      const traceId = await writeTrace(options.pool, { ...entry, usage: event.usage, durationMs });
      if (question !== undefined)
        await keepExchange(options.pool, { tenantId: entry.tenantId, traceId, question, answer });
      send('done', { trace_id: traceId, ...usageJson(event.usage) });
    }
  } catch (error) {
    if (raw.destroyed) return;
    if (!(error instanceof UpstreamError)) options.onError?.(error);
    send('error', { code: error instanceof UpstreamError ? 'UPSTREAM_FAILED' : 'INTERNAL' });
  }
  raw.end();
}
