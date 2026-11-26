// RFC 9457 problem+json responses with a stable `code` (backend rules). Never leak stack traces.
import { STATUS_CODES } from 'node:http';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { z } from 'zod';

export const problemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  code: z.string(),
  detail: z.string().optional(),
  errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  correlation_id: z.string(),
});

export interface ProblemInit {
  status: number;
  code: string;
  detail?: string;
  errors?: { path: string; message: string }[];
}

export function sendProblem(request: FastifyRequest, reply: FastifyReply, init: ProblemInit) {
  return reply
    .code(init.status)
    .type('application/problem+json')
    .send({
      type: 'about:blank',
      title: STATUS_CODES[init.status] ?? 'Error',
      ...init,
      correlation_id: request.id,
    });
}

export function registerProblemHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) =>
    sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' }),
  );
  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      const errors = error.validation.map((issue) => ({
        path: issue.instancePath,
        message: issue.message ?? 'invalid',
      }));
      return sendProblem(request, reply, { status: 400, code: 'VALIDATION_FAILED', errors });
    }
    const status = typeof error.statusCode === 'number' ? error.statusCode : 500;
    if (status >= 400 && status < 500) {
      return sendProblem(request, reply, {
        status,
        code: 'REQUEST_REJECTED',
        detail: error.message,
      });
    }
    request.log.error({ err: error }, 'request failed');
    return sendProblem(request, reply, { status: 500, code: 'INTERNAL_ERROR' });
  });
}
