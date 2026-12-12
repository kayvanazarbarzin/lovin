// Reply helpers shared by the gateway's routes: problem+json errors, usage fields, upstream timeout.
import type { FastifyReply } from 'fastify';
import type { Usage } from './provider.ts';
import type { ServerOptions } from './options.ts';

export function problem(reply: FastifyReply, status: number, code: string, extra?: object) {
  return reply
    .code(status)
    .type('application/problem+json')
    .send({ status, code, ...extra });
}

export function usageJson(usage: Usage) {
  return {
    model_version: usage.modelVersion,
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
  };
}

/** Upper bound for one upstream call (CPU chat can take minutes). */
export const upstreamSignal = (options: ServerOptions) =>
  AbortSignal.timeout(options.timeoutMs ?? 600_000);
