// Accounts and contacts in the web app (T-539): the fields each kind edits and the body a form
// sends. The API normalises (Persian letters, phone, email case) and decides scope and versions.
import type { MessageKey } from '@lavin/i18n';

export type CrmKind = 'accounts' | 'contacts';
export type FieldName = 'name' | 'industry' | 'phone' | 'email' | 'account_id';

export const FIELDS: Readonly<Record<CrmKind, readonly FieldName[]>> = {
  accounts: ['name', 'industry'],
  contacts: ['name', 'phone', 'email', 'account_id'],
};

/** Permissions are `crm.<entity>.view|create|edit`. */
export const ENTITY: Readonly<Record<CrmKind, 'account' | 'contact'>> = {
  accounts: 'account',
  contacts: 'contact',
};

export interface CrmRecord {
  id: string;
  name?: string;
  industry?: string;
  phone?: string;
  email?: string;
  account_id?: string;
  team_id: string | null;
  owner_id: string | null;
  version: number;
  created_at: string;
}

export interface CrmPage {
  items: CrmRecord[];
  next_cursor: string | null;
}

export type RecordForm = Partial<Record<FieldName, string>>;
export type RecordInput = Partial<Record<FieldName, string>>;
export type Parsed = { ok: true; input: RecordInput } | { ok: false; problem: MessageKey };

export const TEXT_MAX = 200;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export const isKind = (value: unknown): value is CrmKind =>
  value === 'accounts' || value === 'contacts';

/** Why a value of a field is refused, or null when it may be sent. */
function fieldProblem(field: FieldName, value: string): MessageKey | null {
  if (value.length > TEXT_MAX) return 'crm.problem.tooLong';
  if (field === 'email' && !EMAIL.test(value)) return 'crm.problem.email';
  if (field === 'account_id' && !UUID.test(value)) return 'crm.problem.invalid';
  return null;
}

/**
 * The API body of a form: trimmed, non-empty values of the kind's fields. Editing (`before`) sends
 * only changed values; the API cannot clear a field, so an emptied field other than the name is
 * left as it was.
 */
export function toInput(kind: CrmKind, form: RecordForm, before?: CrmRecord): Parsed {
  if (!(form.name ?? '').trim()) return { ok: false, problem: 'crm.problem.nameRequired' };
  const input: RecordInput = {};
  for (const field of FIELDS[kind]) {
    const value = (form[field] ?? '').trim();
    if (!value || value === (before?.[field] ?? '')) continue;
    const problem = fieldProblem(field, value);
    if (problem) return { ok: false, problem };
    input[field] = value;
  }
  if (before && Object.keys(input).length === 0)
    return { ok: false, problem: 'crm.problem.unchanged' };
  return { ok: true, input };
}

/** The server's check of a body sent by a form (same rules, no comparison). */
export function validInput(kind: CrmKind, input: unknown): input is RecordInput {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return false;
  const entries = Object.entries(input);
  return (
    entries.length > 0 &&
    entries.every(
      ([field, value]) =>
        FIELDS[kind].includes(field as FieldName) &&
        typeof value === 'string' &&
        value.trim() === value &&
        value.length > 0 &&
        fieldProblem(field as FieldName, value) === null,
    )
  );
}

/** The form's starting values: the record's fields, or the given account for a new contact. */
export function initialForm(kind: CrmKind, record?: CrmRecord, accountId?: string): RecordForm {
  const form: RecordForm = {};
  for (const field of FIELDS[kind]) form[field] = record?.[field] ?? '';
  if (!record && accountId && kind === 'contacts') form.account_id = accountId;
  return form;
}
