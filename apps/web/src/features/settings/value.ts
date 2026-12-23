// Editor text ⇄ setting value by value_type. The API validates again; this only turns form text
// into the JSON the API expects (numbers, booleans, objects) and normalizes Persian input.
import {
  isMessageKey,
  normalizePersian,
  toLatinDigits,
  type Locale,
  type Translate,
} from '@lavin/i18n';

export type ValueType =
  'string' | 'int' | 'bool' | 'json' | 'duration' | 'url' | 'secret_ref' | 'enum';

export interface Setting {
  key: string;
  label_fa: string;
  value_type: ValueType;
  options?: string[];
  /** For secret_ref: the referenced secret's fingerprint. */
  value: unknown;
  version: number;
  sensitivity: 'normal' | 'sensitive' | 'critical';
  requires_restart: boolean;
  has_test: boolean;
  /** Set by the page, not the API: the values to pick from (e.g. channel accounts by name). */
  choices?: { value: string; label: string }[];
  /** Set by the page for `crm.assignment_rules` (T-538): what its rules pick from. */
  assignment?: AssignmentChoices;
}

export interface AssignmentChoices {
  /** `null` when the user may not list the groups: their keys are typed. */
  groups: { value: string; label: string }[] | null;
  teams: { id: string; name: string; members: { id: string; name: string }[] }[];
}

export type VersionStatus =
  'draft' | 'testing' | 'pending_approval' | 'active' | 'superseded' | 'failed' | 'rolled_back';

export interface SettingVersion {
  version: number;
  status: VersionStatus;
  value: unknown;
  actor_id: string;
  approved_by: string | null;
  created_at: string;
  activated_at: string | null;
}

export type Parsed =
  { ok: true; value: unknown } | { ok: false; error: 'required' | 'int' | 'json' };

/** Initial editor text. A secret reference starts empty: the list shows only a fingerprint. */
export function draftOf(setting: Pick<Setting, 'value_type' | 'value'>): string {
  const { value } = setting;
  if (setting.value_type === 'secret_ref' || value === null || value === undefined) return '';
  if (setting.value_type === 'json') return JSON.stringify(value, null, 2);
  return String(value);
}

export function parseDraft(type: ValueType, draft: string): Parsed {
  if (type === 'bool') return { ok: true, value: draft === 'true' };
  const text = type === 'string' ? normalizePersian(draft).trim() : toLatinDigits(draft).trim();
  if (!text) return { ok: false, error: 'required' };
  if (type === 'int') {
    return /^-?\d{1,15}$/.test(text)
      ? { ok: true, value: Number(text) }
      : { ok: false, error: 'int' };
  }
  if (type !== 'json') return { ok: true, value: text };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, error: 'json' };
  }
}

/** Heading of a group of settings (the first part of their keys); an unnamed group keeps it. */
export function groupTitle(namespace: string, t: Translate): string {
  const key = `settings.group.${namespace}`;
  return isMessageKey(key) ? t(key) : namespace;
}

/** Setting definitions carry a Persian label only; other languages show the (English) key. */
export const settingLabel = (setting: Pick<Setting, 'key' | 'label_fa'>, locale: Locale) =>
  locale === 'fa' ? setting.label_fa : setting.key;

/** One-line text for tables; long JSON is shortened. */
export function displayValue(value: unknown, limit = 80): string {
  if (value === null || value === undefined) return '—';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}
