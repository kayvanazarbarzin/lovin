// Server-side reads of the lead pages (T-540). `null` means the API refused (403) or hides the lead
// (404: absent or outside the caller's scope); the page then shows "forbidden".
import type { Session } from '../../lib/auth/store.ts';
import { readJson } from './load.ts';
import type { Lead, LeadFilter, LeadMerge, Person } from './lead-model.ts';

export function loadLeads(session: Session, filter: LeadFilter & { ownerId?: string }) {
  const params = new URLSearchParams({ limit: '50' });
  if (filter.q) params.set('q', filter.q);
  if (filter.status) params.set('status', filter.status);
  if (filter.source) params.set('source', filter.source);
  if (filter.ownerId) params.set('owner_id', filter.ownerId);
  if (filter.cursor) params.set('cursor', filter.cursor.slice(0, 2000));
  return readJson<{ items: Lead[]; next_cursor: string | null }>(
    session,
    `/leads?${params.toString()}`,
  );
}

export function loadLead(session: Session, id: string) {
  return readJson<Lead>(session, `/leads/${id}`);
}

export async function loadMerges(session: Session, id: string) {
  return (await readJson<{ items: LeadMerge[] }>(session, `/leads/${id}/merges`))?.items ?? [];
}

/** People a lead can be handed to; empty without `crm.lead.assign`. */
export async function loadAssignees(session: Session) {
  return (await readJson<{ items: Person[] }>(session, '/crm/assignees'))?.items ?? [];
}

/** The duplicate candidates the caller can open (at most five), with their confidence. */
export async function loadCandidates(session: Session, lead: Lead) {
  const candidates = lead.duplicate_candidates.slice(0, 5);
  const found = await Promise.all(candidates.map((item) => loadLead(session, item.id)));
  return found.flatMap((other, index) =>
    other ? [{ lead: other, confidence: candidates[index]?.confidence ?? 0 }] : [],
  );
}
