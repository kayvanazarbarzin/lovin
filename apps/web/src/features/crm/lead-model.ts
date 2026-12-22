// Lead pages (T-540): the API's lead shape, the list filters read from the address, and the checks
// the server actions run before forwarding. Statuses and sources mirror `@lavin/settings` (a unit
// test compares them); the API validates again.
import { toLatinDigits, type MessageKey } from '@lavin/i18n';

export const LEAD_STATUSES = [
  'new',
  'contacted',
  'qualified',
  'disqualified',
  'converted',
] as const;
export const LEAD_SOURCES = [
  'website',
  'webchat',
  'form',
  'bale',
  'rubika',
  'telegram',
  'phone',
  'email',
  'manual',
  'api',
  'import',
] as const;
/** Sources a person can pick for manual entry: none of them needs a marketing consent. */
export const MANUAL_SOURCES = ['manual', 'phone', 'email'] as const;
export const OVERRIDE_REASONS = [
  'sales_review',
  'verified_information',
  'data_correction',
  'review_complete',
] as const;

/** API problem codes of the lead page's changes; `UNKNOWN_ASSIGNEE` since T-584. */
export const LEAD_PROBLEMS: Readonly<Record<string, MessageKey>> = {
  VERSION_CONFLICT: 'crm.problem.stale',
  VALIDATION_FAILED: 'crm.problem.invalid',
  UNKNOWN_ACCOUNT: 'crm.deal.problem.account',
  UNKNOWN_ASSIGNEE: 'crm.lead.assign.refused',
};

export type LeadStatus = (typeof LEAD_STATUSES)[number];
export type LeadSource = (typeof LEAD_SOURCES)[number];
export type OverrideReason = (typeof OVERRIDE_REASONS)[number];

export interface Lead {
  id: string;
  full_name?: string;
  phone?: string;
  email?: string;
  company_name?: string;
  status: LeadStatus;
  source: LeadSource;
  score: number;
  score_override: number | null;
  owner_id: string | null;
  /** The owner's display name, on GET /leads/{id} (T-592). */
  owner_name?: string | null;
  /** The customer's account (T-538): group rules that place the lead read its groups. */
  account_id?: string | null;
  /** On the list only (T-599): the account's name when the caller may view that account. */
  account_name?: string;
  duplicate_candidates: { id: string; confidence: number }[];
  score_base?: number | null;
  score_reasons?: { field: 'source' | 'status'; equals: string; points: number }[];
  version: number;
  created_at: string;
}

export interface LeadMerge {
  id: string;
  status: 'pending' | 'merged' | 'rolled_back';
  merged_lead_ids: string[];
  merged_by_name: string | null;
  created_at: string;
  rolled_back_at: string | null;
}

export interface Person {
  id: string;
  name: string;
}

const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  values.includes(value as T);

export const isStatus = (value: unknown): value is LeadStatus => isOneOf(LEAD_STATUSES, value);
export const isSource = (value: unknown): value is LeadSource => isOneOf(LEAD_SOURCES, value);
export const isOverrideReason = (value: unknown): value is OverrideReason =>
  isOneOf(OVERRIDE_REASONS, value);

/** The score people see: the manual override wins over the rules. */
export const shownScore = (lead: Pick<Lead, 'score' | 'score_override'>) =>
  lead.score_override ?? lead.score;

export const leadName = (lead: Partial<Lead>) =>
  lead.full_name ?? lead.company_name ?? lead.phone ?? lead.email ?? '—';

type Search = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

export function readLeadSearch(search: Search) {
  const status = one(search['status']);
  const source = one(search['source']);
  const account = one(search['account']);
  return {
    q: one(search['q']).trim().slice(0, 100),
    mine: one(search['mine']) === '1',
    status: isStatus(status) ? status : undefined,
    source: isSource(source) ? source : undefined,
    /** One account's leads (T-596); empty: every account. */
    accountId: UUID_TEXT.test(account) ? account : '',
    cursor: one(search['cursor']),
  };
}
export type LeadFilter = ReturnType<typeof readLeadSearch>;

export function leadListHref(filter: LeadFilter, cursor?: string | null) {
  const params = new URLSearchParams();
  if (cursor) params.set('cursor', cursor);
  if (filter.q) params.set('q', filter.q);
  if (filter.mine) params.set('mine', '1');
  if (filter.status) params.set('status', filter.status);
  if (filter.source) params.set('source', filter.source);
  if (filter.accountId) params.set('account', filter.accountId);
  const query = params.toString();
  return query ? `/crm/leads?${query}` : '/crm/leads';
}

export interface LeadEntry {
  full_name: string;
  company_name: string;
  phone: string;
  email: string;
  source: (typeof MANUAL_SOURCES)[number];
  /** Empty: no account. */
  account_id: string;
}

/** The POST /leads body of a manual entry: empty fields are left out; one contact field is needed. */
export function leadInput(entry: LeadEntry) {
  const input: Record<string, string> = { source: entry.source };
  for (const name of ['full_name', 'company_name', 'phone', 'email'] as const) {
    const value = entry[name].trim();
    if (value) input[name] = name === 'email' ? toLatinDigits(value) : value;
  }
  const hasContact = ['full_name', 'company_name', 'phone', 'email'].some((name) => input[name]);
  if (entry.account_id) input['account_id'] = entry.account_id;
  return hasContact ? input : null;
}

/** Shape checks of the BFF actions; lengths match the API's limits. */
export function validEntry(input: unknown): input is Record<string, string> {
  if (typeof input !== 'object' || input === null) return false;
  const fields = Object.entries(input as Record<string, unknown>);
  const known = new Set(['source', 'full_name', 'company_name', 'phone', 'email', 'account_id']);
  const account = (input as Record<string, unknown>)['account_id'];
  return (
    isOneOf(MANUAL_SOURCES, (input as Record<string, unknown>)['source']) &&
    (account === undefined || (typeof account === 'string' && UUID_TEXT.test(account))) &&
    fields.every(
      ([name, value]) => known.has(name) && typeof value === 'string' && value.length <= 200,
    )
  );
}

export type LeadChange =
  | { kind: 'status'; status: LeadStatus }
  | { kind: 'owner'; ownerId: string }
  | { kind: 'account'; accountId: string }
  | { kind: 'name'; fullName: string }
  | { kind: 'override'; score: number | null; reason: OverrideReason };

/** The merge-patch body of one change on the lead page. */
export function leadPatch(change: LeadChange): Record<string, unknown> {
  if (change.kind === 'status') return { status: change.status };
  if (change.kind === 'owner') return { owner_id: change.ownerId };
  if (change.kind === 'account') return { account_id: change.accountId };
  if (change.kind === 'name') return { full_name: change.fullName.trim() };
  return { score_override: change.score, score_override_reason: change.reason };
}

/** A name the API takes: 1–200 characters after trimming (it normalizes the rest). */
export function validName(text: string): boolean {
  const name = text.trim();
  return name.length > 0 && name.length <= 200;
}

/**
 * The field policy's mask turns a value into stars (keeping at most its last 4 characters), so a
 * masked name starts with `*`. Saving it would overwrite the real name, so the page offers no edit.
 */
export function maskedName(lead: Pick<Lead, 'full_name'>): boolean {
  return lead.full_name?.startsWith('*') ?? false;
}

/** The override typed on the page: empty clears it; otherwise a whole number 0…100. */
export function readOverride(text: string): number | null | 'invalid' {
  const value = toLatinDigits(text).trim();
  if (value === '') return null;
  if (!/^\d{1,3}$/u.test(value)) return 'invalid';
  const score = Number(value);
  return score <= 100 ? score : 'invalid';
}

/** Fields a merge may take from the duplicate (the API allows more; the page offers these). */
export const MERGE_FIELDS = ['full_name', 'company_name', 'phone', 'email'] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];

/** Fields where the duplicate has a value the kept lead does not share. */
export const differing = (kept: Partial<Lead>, duplicate: Partial<Lead>) =>
  MERGE_FIELDS.filter((field) => duplicate[field] && duplicate[field] !== kept[field]);
