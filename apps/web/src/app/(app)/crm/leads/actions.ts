'use server';
// BFF actions of the lead pages (T-540). The API decides permission, scope, the version check
// (412 VERSION_CONFLICT) and the merge rules; these check the shape and forward with the session.
import {
  isOverrideReason,
  isStatus,
  leadPatch,
  MERGE_FIELDS,
  validEntry,
  validName,
  type Lead,
  type LeadChange,
} from '../../../../features/crm/lead-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

export async function createLead(input: unknown): Promise<Outcome<Lead>> {
  if (!validEntry(input)) return invalid;
  return callApi('/leads', post(input));
}

function validChange(change: LeadChange): boolean {
  if (change.kind === 'status') return isStatus(change.status);
  if (change.kind === 'owner') return UUID.test(change.ownerId);
  if (change.kind === 'account') return UUID.test(change.accountId);
  if (change.kind === 'name')
    return typeof change.fullName === 'string' && validName(change.fullName);
  const score = change.score;
  const scoreOk = score === null || (Number.isInteger(score) && score >= 0 && score <= 100);
  return change.kind === 'override' && scoreOk && isOverrideReason(change.reason);
}

export async function changeLead(
  target: { id: string; version: number },
  change: LeadChange,
): Promise<Outcome<Lead>> {
  const { id, version } = target;
  if (!UUID.test(id) || !Number.isSafeInteger(version) || version < 0) return invalid;
  if (!validChange(change)) return invalid;
  return callApi(`/leads/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/merge-patch+json', 'if-match': `"${version}"` },
    body: JSON.stringify(leadPatch(change)),
  });
}

/** Merges `duplicateId` into `keptId`; `taken` lists the fields whose value comes from the duplicate. */
export async function mergeLead(input: {
  keptId: string;
  duplicateId: string;
  taken: string[];
}): Promise<Outcome<{ merge_id: string }>> {
  const { keptId, duplicateId, taken } = input;
  if (!UUID.test(keptId) || !UUID.test(duplicateId) || keptId === duplicateId) return invalid;
  if (!taken.every((field) => (MERGE_FIELDS as readonly string[]).includes(field))) return invalid;
  const fieldResolution = Object.fromEntries(taken.map((field) => [field, duplicateId]));
  return callApi(
    `/leads/${keptId}/merge`,
    post({ duplicate_ids: [duplicateId], field_resolution: fieldResolution }),
  );
}

export async function rollbackMerge(mergeId: string): Promise<Outcome<{ status: string }>> {
  if (!UUID.test(mergeId)) return invalid;
  return callApi(`/leads/merges/${mergeId}/rollback`, post());
}
