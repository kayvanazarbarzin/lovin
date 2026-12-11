// The staff view of one document version and the signed-in caller of the document routes.
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { content, createBody, DocumentError, type Caller } from './documents.ts';
import type { Snapshot } from './versions.ts';

export const documentView = z.object({
  paragraphs: z.array(z.string()),
  discount_percent: content.shape.discount_percent,
  id: z.guid(),
  version: z.int(),
  kind: z.enum(['quote', 'contract']),
  template_key: createBody.shape.template_key,
  title: z.string(),
  state: z.string(),
  created_at: z.iso.datetime(),
});

export function caller(request: FastifyRequest): Caller {
  if (!request.access?.userId) throw new DocumentError(403, 'AUTHZ_DENIED');
  return {
    access: request.access,
    actor: { type: 'user', id: request.access.userId, correlationId: request.id },
  };
}

export function view(row: Snapshot) {
  return {
    id: row.document_id,
    version: row.version,
    kind: row.kind,
    template_key: row.template_key,
    title: row.title,
    paragraphs: row.paragraphs,
    discount_percent: Number(row.discount_percent),
    state: row.state,
    created_at: row.created_at.toISOString(),
  };
}
