// Accounts and contacts in the web app (T-539): the fields each kind edits and the body a form
// sends. The API normalises (Persian letters, phone, email case) and decides scope and versions.
import type { MessageKey } from '@lavin/i18n';

export type CrmKind = 'accounts' | 'contacts';
export type FieldName = 'name' | 'phone' | 'email' | 'account_id' | AccountField;
/** T-536: classification keys of the tenant's lists and the address. */
export type AccountField =
  | 'customer_type'
  | 'tier'
  | 'industry'
  | 'country'
  | 'province'
  | 'city'
  | 'postal_code'
  | 'address_line';

export const FIELDS: Readonly<Record<CrmKind, readonly FieldName[]>> = {
  accounts: [
    'name',
    'customer_type',
    'tier',
    'industry',
    'country',
    'province',
    'city',
    'postal_code',
    'address_line',
  ],
  contacts: ['name', 'phone', 'email', 'account_id'],
};

/** Permissions are `crm.<entity>.view|create|edit`. */
export const ENTITY: Readonly<Record<CrmKind, 'account' | 'contact'>> = {
  accounts: 'account',
  contacts: 'contact',
};

export type CrmRecord = Partial<Record<FieldName, string>> & {
  id: string;
  team_id: string | null;
  owner_id: string | null;
  version: number;
  created_at: string;
};

export interface CrmPage {
  items: CrmRecord[];
  next_cursor: string | null;
}

export type RecordForm = Partial<Record<FieldName, string>>;
/** The text fields show instead of their stored values (labels of list keys). */
export type Shown = Partial<Record<FieldName, string>>;
/** Fields that read left to right in any UI language. */
export const LTR_FIELDS: ReadonlySet<FieldName> = new Set(['phone', 'email', 'postal_code']);
/** `null` clears a field on an edit (T-581). */
export type RecordInput = Partial<Record<FieldName, string | null>>;
/** Fields every record keeps: the name, and an account's country. */
const KEPT: ReadonlySet<FieldName> = new Set(['name', 'country']);
export type Parsed = { ok: true; input: RecordInput } | { ok: false; problem: MessageKey };

export const TEXT_MAX = 200;
const MAX: Partial<Record<FieldName, number>> = {
  country: 2,
  province: 100,
  city: 100,
  postal_code: 20,
  address_line: 300,
};
export const maxLength = (field: FieldName) => MAX[field] ?? TEXT_MAX;
/** An account created without a country is in Iran (T-536). */
export const DEFAULT_COUNTRY = 'IR';
const COUNTRY = /^[A-Za-z]{2}$/u;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export const isKind = (value: unknown): value is CrmKind =>
  value === 'accounts' || value === 'contacts';

/** Why a value of a field is refused, or null when it may be sent. */
function fieldProblem(field: FieldName, value: string): MessageKey | null {
  if (value.length > maxLength(field)) return 'crm.problem.tooLong';
  if (field === 'email' && !EMAIL.test(value)) return 'crm.problem.email';
  if (field === 'country' && !COUNTRY.test(value)) return 'crm.problem.country';
  if (field === 'account_id' && !UUID.test(value)) return 'crm.problem.invalid';
  return null;
}

/**
 * The API body of a form: trimmed, non-empty values of the kind's fields. Editing (`before`) sends
 * only changed values, and `null` for an emptied field (T-581) but the name and the country, which
 * a record keeps (an emptied country is refused).
 */
export function toInput(kind: CrmKind, form: RecordForm, before?: CrmRecord): Parsed {
  if (!(form.name ?? '').trim()) return { ok: false, problem: 'crm.problem.nameRequired' };
  const input: RecordInput = {};
  for (const field of FIELDS[kind]) {
    const value = (form[field] ?? '').trim();
    if (value === (before?.[field] ?? '') || (!value && !before)) continue;
    if (!value && !KEPT.has(field)) {
      input[field] = null;
      continue;
    }
    const problem = fieldProblem(field, value);
    if (problem) return { ok: false, problem };
    input[field] = value;
  }
  if (before && Object.keys(input).length === 0)
    return { ok: false, problem: 'crm.problem.unchanged' };
  return { ok: true, input };
}

function validValue(field: FieldName, value: unknown): boolean {
  if (value === null) return !KEPT.has(field);
  return (
    typeof value === 'string' &&
    value.trim() === value &&
    value.length > 0 &&
    fieldProblem(field, value) === null
  );
}

/** The server's check of a body sent by a form (same rules, no comparison). */
export function validInput(kind: CrmKind, input: unknown): input is RecordInput {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return false;
  const entries = Object.entries(input);
  return (
    entries.length > 0 &&
    entries.every(
      ([field, value]) =>
        FIELDS[kind].includes(field as FieldName) && validValue(field as FieldName, value),
    )
  );
}

/**
 * The form's starting values: the record's fields; a new contact starts with the given account,
 * a new account in Iran.
 */
export function initialForm(kind: CrmKind, record?: CrmRecord, accountId?: string): RecordForm {
  const form: RecordForm = {};
  for (const field of FIELDS[kind]) form[field] = record?.[field] ?? '';
  if (!record && accountId && kind === 'contacts') form.account_id = accountId;
  if (!record && kind === 'accounts') form.country = DEFAULT_COUNTRY;
  return form;
}
