// Brandguard results over HTTP (T-319): `GET /drafts/{id}/brandguard` lists the check of each
// version that went to review, newest first, with every check's status and reasons — what the
// approver sees before deciding. content.draft.view; a hidden draft is 404 + audit.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import type { ContentDeps } from './asset-http.ts';
import { listBrandguard } from './brandguard.ts';
import { visibleDraft } from './draft-http.ts';
import { DRAFT_VIEW } from './drafts.ts';

const status = z.enum(['pass', 'warn', 'fail']);
const reason = z.object({ code: z.string(), detail: z.string().optional() });
const checkView = z.object({
  version_number: z.number().int(),
  status,
  checks: z.array(z.object({ key: z.string(), status, reasons: z.array(reason) })),
  brand_core_version_id: z.guid().nullable(),
  rubric: z
    .object({
      prompt_key: z.string(),
      prompt_version: z.number().int().nullable(),
      model_version: z.string(),
      trace_id: z.guid(),
    })
    .nullable(),
  checked_at: z.iso.datetime(),
});

export function brandguardRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = {
      tags: ['content'],
      params: z.object({ id: z.guid() }),
      response: { 200: z.object({ items: z.array(checkView) }) },
    };
    app.get(
      '/drafts/:id/brandguard',
      { config: { permission: DRAFT_VIEW }, schema },
      async (request, reply) => {
        const draft = await visibleDraft(options.pool, request, request.params.id);
        if (!draft)
          return sendDenied(options.audit, request, reply, { status: 404, action: DRAFT_VIEW });
        const rows = await listBrandguard(options.pool, draft.id);
        const items = rows.map((row) => ({
          ...row,
          rubric: row.rubric as z.infer<typeof checkView>['rubric'],
          checked_at: row.checked_at.toISOString(),
        }));
        return reply.send({ items });
      },
    );
  };
}
