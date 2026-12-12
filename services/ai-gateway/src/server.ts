// AI gateway HTTP API (ADR-004 §1). Service tokens only. `POST /v1/chat` streams Server-Sent
// Events (`delta`, then `done` or `error`); `/v1/embed` and `/v1/rerank` answer JSON. Every
// successful call writes one aiml.response_trace row with the caller's correlation id.
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { VerifyServiceToken } from './auth.ts';
import {
  activePrompt,
  enginesReady,
  keepExchange,
  promptVersion,
  resolveModel,
  writeTrace,
  type GatewayDeps,
  type TraceEntry,
} from './gateway.ts';
import { UpstreamError, type ChatEvent, type Usage } from './provider.ts';

export interface ServerOptions extends GatewayDeps {
  verify: VerifyServiceToken;
  /** Upper bound for one upstream call (CPU chat can take minutes). */
  timeoutMs?: number;
  onError?: (error: unknown) => void;
  /** The release shown on the system status page (LAVIN_VERSION, T-351). */
  version?: string | null;
}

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
const embedBody = z.strictObject({ texts: z.array(z.string().max(20_000)).min(1).max(64) });
const rerankBody = z.strictObject({
  query: z.string().min(1).max(20_000),
  documents: z.array(z.string().max(20_000)).min(1).max(100),
});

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
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-correlation-id', request.id);
    if (request.url.startsWith('/health/')) return;
    const verified = await options.verify(request.headers.authorization);
    if (verified.ok) {
      request.tenantId = verified.principal.tenantId;
      return;
    }
    const status = { invalid: 401, forbidden: 403, unavailable: 503 }[verified.reason];
    return problem(
      reply,
      status,
      verified.reason === 'unavailable' ? 'AUTHN_UNAVAILABLE' : 'AUTHN_FAILED',
    );
  });
  app.get('/health/live', async () => ({ status: 'ok', version: options.version ?? null }));
  app.get('/health/ready', (_request, reply) => readiness(options, reply));
  app.post('/v1/chat', (request, reply) => chat(options, request, reply));
  app.post('/v1/embed', (request, reply) => embed(options, request, reply));
  app.post('/v1/rerank', (request, reply) => rerank(options, request, reply));
  app.setErrorHandler(async (error, _request, reply) => {
    if (error instanceof UpstreamError) return problem(reply, 502, 'UPSTREAM_FAILED');
    if ((error as { statusCode?: number }).statusCode === 400) {
      return problem(reply, 400, 'INVALID_REQUEST');
    }
    options.onError?.(error);
    return problem(reply, 500, 'INTERNAL');
  });
  return app;
}

declare module 'fastify' {
  interface FastifyRequest {
    tenantId: string;
  }
}

/** Readiness of the local model engines (T-412): the worker's provider-health metric reads it. */
async function readiness(options: ServerOptions, reply: FastifyReply) {
  const ready = await enginesReady(options);
  return reply.code(ready ? 200 : 503).send({ status: ready ? 'ok' : 'unavailable' });
}

function problem(reply: FastifyReply, status: number, code: string, extra?: object) {
  return reply
    .code(status)
    .type('application/problem+json')
    .send({ status, code, ...extra });
}

const signal = (options: ServerOptions) => AbortSignal.timeout(options.timeoutMs ?? 600_000);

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
      signal: AbortSignal.any([signal(options), disconnected.signal]),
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

function usageJson(usage: Usage) {
  return {
    model_version: usage.modelVersion,
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
  };
}

async function embed(options: ServerOptions, request: FastifyRequest, reply: FastifyReply) {
  const body = embedBody.safeParse(request.body);
  if (!body.success) return problem(reply, 400, 'INVALID_REQUEST');
  const resolved = await resolveModel(options, request.tenantId, 'embed');
  if (!resolved.ok)
    return problem(reply, resolved.status, resolved.code, { reason: resolved.reason });
  const started = performance.now();
  const result = await resolved.provider.embed({
    model: resolved.model,
    texts: body.data.texts,
    signal: signal(options),
  });
  const traceId = await writeTrace(options.pool, {
    tenantId: request.tenantId,
    correlationId: request.id,
    usage: result.usage,
    durationMs: performance.now() - started,
  });
  return { vectors: result.vectors, trace_id: traceId, ...usageJson(result.usage) };
}

async function rerank(options: ServerOptions, request: FastifyRequest, reply: FastifyReply) {
  const body = rerankBody.safeParse(request.body);
  if (!body.success) return problem(reply, 400, 'INVALID_REQUEST');
  const resolved = await resolveModel(options, request.tenantId, 'rerank');
  if (!resolved.ok)
    return problem(reply, resolved.status, resolved.code, { reason: resolved.reason });
  const started = performance.now();
  const result = await resolved.provider.rerank({
    model: resolved.model,
    ...body.data,
    signal: signal(options),
  });
  const traceId = await writeTrace(options.pool, {
    tenantId: request.tenantId,
    correlationId: request.id,
    usage: result.usage,
    durationMs: performance.now() - started,
  });
  return { scores: result.scores, trace_id: traceId, ...usageJson(result.usage) };
}
