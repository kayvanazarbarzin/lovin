// Lead merge with rollback (SALE-002, T-106). The kept lead takes the chosen field values, the
// duplicates are soft-deleted in Corteza and their tasks move to the kept lead. `sale.lead_merge`
// holds what a rollback needs: the kept lead's fields before the merge, the merged ids and the
// moved task links. Every step is audited; nothing is ever merged without this explicit request.
import { inScope, recordIdOf, type CrmRecord } from '@lavin/crm-adapter';
import type { Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { relinkTasks } from '../tasks/index.ts';
import { recordMergeStep } from './merge-log.ts';
import type { CrmOptions } from './options.ts';

/** Fields a merge may take from another lead (ownership stays with the kept lead). */
const MERGEABLE = new Set([
  'full_name',
  'phone',
  'email',
  'company_name',
  'source',
  'source_ref',
  'campaign_id',
  'consent_id',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
]);

export interface MergeRequest {
  access: Access;
  correlationId: string;
  keptId: string;
  duplicateIds: string[];
  fieldResolution: Record<string, string>;
}

export type MergeOutcome =
  | { kind: 'done'; mergeId: string; lead: CrmRecord }
  | { kind: 'not_found' }
  | { kind: 'invalid'; detail: string };

async function editable(options: CrmOptions, access: Access, ids: string[]) {
  const records: CrmRecord[] = [];
  for (const id of ids) {
    const recordId = recordIdOf(access.tenantId, 'lead', id);
    const record = recordId ? await options.crm.get(access, 'lead', recordId) : null;
    if (!record || !inScope(access, 'crm.lead.edit', record)) return null;
    records.push(record);
  }
  return records;
}

function resolveFields(input: MergeRequest, byId: Map<string, CrmRecord>) {
  const fields: Record<string, unknown> = {};
  for (const [field, sourceId] of Object.entries(input.fieldResolution)) {
    const source = byId.get(sourceId);
    if (!MERGEABLE.has(field)) return `field ${field} cannot be merged`;
    if (!source) return `${sourceId} is not part of this merge`;
    fields[field] = source.fields[field] ?? null;
    if (field === 'full_name' && source.fields[field]) fields['title'] = source.fields[field];
  }
  return fields;
}

async function insertMerge(pool: Pool, input: MergeRequest, kept: CrmRecord, merged: CrmRecord[]) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO sale.lead_merge (tenant_id, kept_record_id, merged_record_ids, snapshot, status, merged_by)
     VALUES ($1, $2, $3, $4, 'pending', $5) RETURNING id`,
    [
      input.access.tenantId,
      kept.id,
      merged.map((record) => record.id),
      kept.fields,
      input.access.userId,
    ],
  );
  return rows[0]?.id ?? '';
}

export async function mergeLeads(options: CrmOptions, input: MergeRequest): Promise<MergeOutcome> {
  const ids = [input.keptId, ...input.duplicateIds];
  if (new Set(ids).size !== ids.length) return { kind: 'invalid', detail: 'duplicate ids repeat' };
  const records = await editable(options, input.access, ids);
  if (!records) return { kind: 'not_found' };
  const [kept, ...merged] = records as [CrmRecord, ...CrmRecord[]];
  const byId = new Map(records.map((record, index) => [ids[index] ?? '', record]));
  const fields = resolveFields(input, byId);
  if (typeof fields === 'string') return { kind: 'invalid', detail: fields };
  const mergeId = await insertMerge(options.pool, input, kept, merged);
  const lead = await options.crm.update(input.access, 'lead', kept.id, {
    fields,
    revision: kept.revision,
  });
  for (const record of merged) await options.crm.remove(input.access, 'lead', record.id);
  await recordMergeStep(options.pool, input, {
    mergeId,
    step: 'merge',
    relink: (tx) =>
      relinkTasks(tx, {
        tenantId: input.access.tenantId,
        relatedType: 'lead',
        from: input.duplicateIds,
        to: input.keptId,
      }),
  });
  return { kind: 'done', mergeId, lead: lead ?? kept };
}
