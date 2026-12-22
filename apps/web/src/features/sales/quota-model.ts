// Sales quotas and territories (T-503): the shapes the API returns, the form input checks and the
// Jalali period labels of the quota page ("مهر ۱۴۰۵", "فصل ۳ ۱۴۰۵").
import {
  formatJalaliMonth,
  fromJalali,
  toLatinDigits,
  type Locale,
  type MessageKey,
  type Translate,
} from '@lavin/i18n';

export const OWNER_TYPES = ['team', 'user', 'territory', 'group'] as const;
export type OwnerType = (typeof OWNER_TYPES)[number];
export type PeriodKind = 'month' | 'quarter';

export interface Period {
  kind: PeriodKind;
  year: number;
  number: number;
}

export interface Territory {
  id: string;
  name: string;
  groups: { id: string; key: string; name: string }[];
  version: number;
}

export interface GroupChoice {
  id: string;
  name: string;
}

export interface Quota {
  id: string;
  owner_type: OwnerType;
  owner_id: string;
  owner_name: string | null;
  team_id: string;
  team_name: string;
  period: Period;
  target_amount: number;
  currency: string;
  version: number;
}

export interface QuotaTeam {
  id: string;
  name: string;
  members: { id: string; name: string }[];
}

export interface QuotaInput {
  owner_type: OwnerType;
  owner_id: string;
  team_id?: string;
  period: Period;
  target_amount: number;
}

/** What `PATCH /sales/quotas/{id}` may change here: the owner and the team stay (T-597). */
export interface QuotaPatch {
  period: Period;
  target_amount: number;
}

/** The quota form's fields as typed (selects hold strings). */
export interface QuotaDraft {
  ownerType: OwnerType;
  ownerId: string;
  teamId: string;
  kind: PeriodKind;
  number: string;
  year: string;
  amount: string;
}

/** API problem codes of the quota page → message keys. */
export const QUOTA_PROBLEMS: Readonly<Record<string, MessageKey>> = {
  VALIDATION_FAILED: 'quota.problem.invalid',
  QUOTA_OVERLAP: 'quota.problem.overlap',
  QUOTA_TEAM: 'quota.problem.team',
  QUOTA_OWNER: 'quota.problem.owner',
  TERRITORY_NAME_TAKEN: 'quota.problem.nameTaken',
  TERRITORY_IN_USE: 'quota.problem.inUse',
  UNKNOWN_GROUP: 'quota.problem.unknownGroup',
  VERSION_CONFLICT: 'quota.problem.stale',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** A typed number with Persian or Latin digits and optional thousands separators; NaN if none. */
export function typedNumber(text: string) {
  const plain = toLatinDigits(text).replace(/[\s,٬]/gu, '');
  return /^\d+(\.\d+)?$/u.test(plain) ? Number(plain) : Number.NaN;
}

export function validPeriod(period: Period) {
  const most = period.kind === 'month' ? 12 : period.kind === 'quarter' ? 4 : 0;
  return (
    Number.isInteger(period.year) &&
    period.year >= 1300 &&
    period.year <= 1600 &&
    Number.isInteger(period.number) &&
    period.number >= 1 &&
    period.number <= most
  );
}

const validAmount = (amount: number) => Number.isFinite(amount) && amount > 0 && amount <= 1e15;

/** The shape the API accepts; it still checks the team scope, the owner and overlaps. */
export function validQuota(input: QuotaInput) {
  return (
    OWNER_TYPES.includes(input.owner_type) &&
    UUID.test(input.owner_id) &&
    (input.team_id === undefined || UUID.test(input.team_id)) &&
    validPeriod(input.period) &&
    validAmount(input.target_amount)
  );
}

export function validQuotaPatch(patch: QuotaPatch) {
  return validPeriod(patch.period) && validAmount(patch.target_amount);
}

/** The form's starting values for an edited quota: its own period and amount. */
export function quotaDraft(quota: Quota): QuotaDraft {
  return {
    ownerType: quota.owner_type,
    ownerId: quota.owner_id,
    teamId: quota.team_id,
    kind: quota.period.kind,
    number: String(quota.period.number),
    year: String(quota.period.year),
    amount: String(quota.target_amount),
  };
}

export function quotaPatch(draft: QuotaDraft): QuotaPatch {
  const period = { kind: draft.kind, year: typedNumber(draft.year), number: Number(draft.number) };
  return { period, target_amount: typedNumber(draft.amount) };
}

/** "تیم: فروش تهران": the owner's kind and name, as the row, its buttons and the form name it. */
export function ownerLabel(quota: Quota, t: Translate) {
  return `${t(`quota.ownerType.${quota.owner_type}`)}: ${quota.owner_name ?? '—'}`;
}

/**
 * The groups a territory form offers: the caller's group list, plus the edited territory's own
 * groups the list lacks (a manager without `crm.group.view` has no list but may still rename).
 */
export function territoryChoices(groups: GroupChoice[], editing: Territory | null) {
  const own = (editing?.groups ?? []).filter(
    (group) => !groups.some((item) => item.id === group.id),
  );
  return [...groups, ...own.map((group) => ({ id: group.id, name: group.name }))];
}

export function validTerritory(input: { name: string; group_ids: string[] }) {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const ids = Array.isArray(input.group_ids) ? input.group_ids : [];
  return (
    name.length >= 1 &&
    name.length <= 120 &&
    ids.length >= 1 &&
    ids.length <= 20 &&
    new Set(ids).size === ids.length &&
    ids.every((id) => UUID.test(id))
  );
}

const tag = (locale: Locale) => (locale === 'fa' ? 'fa-IR-u-ca-persian' : 'en-u-ca-persian');
/** Noon of the 15th in UTC: formatting it in UTC never slips into a neighbouring month. */
const midMonth = (year: number, month: number) =>
  fromJalali({ year, month, day: 15, hour: 12 }, 'UTC');

export function monthName(month: number, locale: Locale) {
  const format = new Intl.DateTimeFormat(tag(locale), { month: 'long', timeZone: 'UTC' });
  return format.format(midMonth(1405, month));
}

/** A year as written in dates: Persian digits in `fa`, no thousands separator. */
export function yearText(year: number, locale: Locale) {
  const format = new Intl.NumberFormat(locale === 'fa' ? 'fa-IR' : 'en-US', { useGrouping: false });
  return format.format(year);
}

export function periodLabel(period: Period, t: Translate, locale: Locale) {
  if (period.kind === 'month')
    return formatJalaliMonth(midMonth(period.year, period.number), { locale, timeZone: 'UTC' });
  return t('quota.quarterOf', { number: period.number, year: yearText(period.year, locale) });
}

export function amountText(amount: number, currency: string, locale: Locale) {
  const format = new Intl.NumberFormat(locale === 'fa' ? 'fa-IR' : 'en-US', {
    style: 'currency',
    currency,
    maximumFractionDigits: 2,
  });
  return format.format(amount);
}
