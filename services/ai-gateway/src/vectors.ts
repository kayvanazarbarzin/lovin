// `POST /v1/embed` and `/v1/rerank` (ADR-004 §1): JSON in, JSON out, one trace row per call.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { resolveModel, writeTrace } from './gateway.ts';
import { problem, upstreamSignal, usageJson } from './reply.ts';
import type { ServerOptions } from './options.ts';

const embedBody = z.strictObject({ texts: z.array(z.string().max(20_000)).min(1).max(64) });
const rerankBody = z.strictObject({
  query: z.string().min(1).max(20_000),
  documents: z.array(z.string().max(20_000)).min(1).max(100),
});

export async function embed(options: ServerOptions, request: FastifyRequest, reply: FastifyReply) {
  const body = embedBody.safeParse(request.body);
  if (!body.success) return problem(reply, 400, 'INVALID_REQUEST');
  const resolved = await resolveModel(options, request.tenantId, 'embed');
  if (!resolved.ok)
    return problem(reply, resolved.status, resolved.code, { reason: resolved.reason });
  const started = performance.now();
  const result = await resolved.provider.embed({
    model: resolved.model,
    texts: body.data.texts,
    signal: upstreamSignal(options),
  });
  const traceId = await writeTrace(options.pool, {
    tenantId: request.tenantId,
    correlationId: request.id,
    usage: result.usage,
    durationMs: performance.now() - started,
  });
  return { vectors: result.vectors, trace_id: traceId, ...usageJson(result.usage) };
}

export async function rerank(options: ServerOptions, request: FastifyRequest, reply: FastifyReply) {
  const body = rerankBody.safeParse(request.body);
  if (!body.success) return problem(reply, 400, 'INVALID_REQUEST');
  const resolved = await resolveModel(options, request.tenantId, 'rerank');
  if (!resolved.ok)
    return problem(reply, resolved.status, resolved.code, { reason: resolved.reason });
  const started = performance.now();
  const result = await resolved.provider.rerank({
    model: resolved.model,
    ...body.data,
    signal: upstreamSignal(options),
  });
  const traceId = await writeTrace(options.pool, {
    tenantId: request.tenantId,
    correlationId: request.id,
    usage: result.usage,
    durationMs: performance.now() - started,
  });
  return { scores: result.scores, trace_id: traceId, ...usageJson(result.usage) };
}
