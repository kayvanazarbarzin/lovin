// Merge rollback (SALE-002): the merged leads are restored (undeleted in Corteza), the kept lead
// gets back exactly the fields it had before the merge, and each moved task returns to its lead.
import type { CrmRecord } from '@lavin/crm-adapter';
import { restoreTaskLinks, type TaskLink } from '../tasks/index.ts';
import { recordMergeStep, type StepContext } from './merge-log.ts';
import type { CrmOptions } from './options.ts';

export type RollbackOutcome =
  { kind: 'done'; lead: CrmRecord } | { kind: 'not_found' } | { kind: 'already_rolled_back' };

interface MergeRow {
  kept_record_id: string;
  merged_record_ids: string[];
  snapshot: Record<string, unknown>;
  moved_links: TaskLink[];
  status: 'pending' | 'merged' | 'rolled_back';
}

async function loadMerge(options: CrmOptions, context: StepContext, mergeId: string) {
  const { rows } = await options.pool.query<MergeRow>(
    `SELECT kept_record_id, merged_record_ids, snapshot, moved_links, status
       FROM sale.lead_merge WHERE tenant_id = $1 AND id = $2`,
    [context.access.tenantId, mergeId],
  );
  return rows[0] ?? null;
}

export async function rollbackMerge(
  options: CrmOptions,
  context: StepContext & { mergeId: string },
): Promise<RollbackOutcome> {
  const { access } = context;
  const merge = await loadMerge(options, context, context.mergeId);
  if (!merge) return { kind: 'not_found' };
  if (merge.status === 'rolled_back') return { kind: 'already_rolled_back' };
  for (const id of merge.merged_record_ids)
    if (!(await options.crm.restore(access, 'lead', id))) return { kind: 'not_found' };
  const current = await options.crm.get(access, 'lead', merge.kept_record_id);
  if (!current) return { kind: 'not_found' };
  const cleared = Object.fromEntries(Object.keys(current.fields).map((name) => [name, null]));
  const lead = await options.crm.update(access, 'lead', current.id, {
    fields: { ...cleared, ...merge.snapshot },
    revision: current.revision,
  });
  await recordMergeStep(options.pool, context, {
    mergeId: context.mergeId,
    step: 'rollback',
    relink: async (tx) => {
      await restoreTaskLinks(tx, access.tenantId, merge.moved_links);
      return [];
    },
  });
  return { kind: 'done', lead: lead ?? current };
}
