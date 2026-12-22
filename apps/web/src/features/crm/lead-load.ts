// Server-side reads of the lead pages (T-540). `null` means the API refused (403) or hides the lead
// (404: absent or outside the caller's scope); the page then shows "forbidden".
import type { Session } from '../../lib/auth/store.ts';
import { loadRecord, readJson } from './load.ts';
import type { Lead, LeadFilter, LeadMerge, Person } from './lead-model.ts';

export function loadLeads(session: Session, filter: LeadFilter & { ownerId?: string }) {
  const params = new URLSearchParams({ limit: '50' });
  if (filter.q) params.set('q', filter.q);
  if (filter.status) params.set('status', filter.status);
  if (filter.source) params.set('source', filter.source);
  if (filter.ownerId) params.set('owner_id', filter.ownerId);
  if (filter.accountId) params.set('account_id', filter.accountId);
  if (filter.cursor) params.set('cursor', filter.cursor.slice(0, 2000));
  return readJson<{ items: Lead[]; next_cursor: string | null }>(
    session,
    `/leads?${params.toString()}`,
  );
}

/**
 * The name of the account a list is filtered by (T-596): a listed lead of it carries the name when
 * the caller may see it (T-599); with no such lead on the page, one read of the account, as opening
 * it would (only for callers with `crm.account.view`). '' when the caller may not see it.
 */
export async function filteredAccountName(
  session: Session,
  leads: Lead[],
  accountId: string,
  canView: boolean,
) {
  const listed = leads.find((lead) => lead.account_id === accountId);
  if (listed || !canView) return listed?.account_name ?? '';
  return (await loadRecord(session, 'accounts', accountId))?.name ?? '';
}

export function loadLead(session: Session, id: string) {
  return readJson<Lead>(session, `/leads/${id}`);
}

export async function loadMerges(session: Session, id: string) {
  return (await readJson<{ items: LeadMerge[] }>(session, `/leads/${id}/merges`))?.items ?? [];
}

/**
 * People a lead can be handed to; empty without `crm.lead.assign`. With `leadId` only those who
 * may read that lead once they own it (T-584).
 */
export async function loadAssignees(session: Session, leadId?: string) {
  const path = leadId ? `/crm/assignees?lead_id=${encodeURIComponent(leadId)}` : '/crm/assignees';
  return (await readJson<{ items: Person[] }>(session, path))?.items ?? [];
}

/** The duplicate candidates the caller can open (at most five), with their confidence. */
export async function loadCandidates(session: Session, lead: Lead) {
  const candidates = lead.duplicate_candidates.slice(0, 5);
  const found = await Promise.all(candidates.map((item) => loadLead(session, item.id)));
  return found.flatMap((other, index) =>
    other ? [{ lead: other, confidence: candidates[index]?.confidence ?? 0 }] : [],
  );
}
