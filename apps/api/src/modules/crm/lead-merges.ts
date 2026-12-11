// GET /leads/{id}/merges (T-540, SALE-002): the merges that kept this lead, newest first, so the
// lead page can show the history and offer a rollback to those with `crm.lead.merge`. Ids and
// names of who acted only; the merged leads' field values stay in Corteza.
import type { Access } from '@lavin/authz';
import { recordAggregateId, recordIdOf } from '@lavin/crm-adapter';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import type { CrmOptions } from './options.ts';
import { idParams } from './schema.ts';

const merge = z.object({
  id: z.guid(),
  status: z.enum(['pending', 'merged', 'rolled_back']),
  merged_lead_ids: z.array(z.guid()),
  merged_by: z.guid(),
  merged_by_name: z.string().nullable(),
  created_at: z.string(),
  rolled_back_by: z.guid().nullable(),
  rolled_back_by_name: z.string().nullable(),
  rolled_back_at: z.string().nullable(),
});
const mergeList = z.object({ items: z.array(merge) });

interface MergeRow {
  id: string;
  status: 'pending' | 'merged' | 'rolled_back';
  merged_record_ids: string[];
  merged_by: string;
  merged_by_name: string | null;
  created_at: Date;
  rolled_back_by: string | null;
  rolled_back_by_name: string | null;
  rolled_back_at: Date | null;
}

const MERGES = `
  SELECT m.id, m.status, m.merged_record_ids, m.merged_by, merger.display_name AS merged_by_name,
         m.created_at, m.rolled_back_by, undoer.display_name AS rolled_back_by_name, m.rolled_back_at
    FROM sale.lead_merge m
    LEFT JOIN orgs.user_profile merger ON merger.tenant_id = m.tenant_id AND merger.id = m.merged_by
    LEFT JOIN orgs.user_profile undoer
           ON undoer.tenant_id = m.tenant_id AND undoer.id = m.rolled_back_by
   WHERE m.tenant_id = $1 AND m.kept_record_id = $2
   ORDER BY m.created_at DESC, m.id
   LIMIT 100`;

export function leadMergeHistoryRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'crm.lead.view' as const };
    const schema = { tags: ['crm'], params: idParams, response: { 200: mergeList } };
    app.get('/leads/:id/merges', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const recordId = recordIdOf(access.tenantId, 'lead', request.params.id);
      const record = recordId ? await options.crm.get(access, 'lead', recordId) : null;
      if (!record)
        return sendDenied(options.audit, request, reply, { status: 404, action: 'crm.lead.view' });
      const { rows } = await options.pool.query<MergeRow>(MERGES, [access.tenantId, record.id]);
      const lead = (id: string) => recordAggregateId(access.tenantId, 'lead', id);
      return {
        items: rows.map(({ merged_record_ids, created_at, rolled_back_at, ...row }) => ({
          ...row,
          merged_lead_ids: merged_record_ids.map(lead),
          created_at: created_at.toISOString(),
          rolled_back_at: rolled_back_at?.toISOString() ?? null,
        })),
      };
    });
  };
}
