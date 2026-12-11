// Customer groups in the UI (T-537): the API's shapes, the editable rule and how a condition's
// values are read. Attributes with a known list (types, tiers, industries, provinces) are picked
// from it; the others are typed, several values separated by commas.
import { toLatinDigits } from '@lavin/i18n';

export const GROUP_KINDS = ['manual', 'rule', 'mixed'] as const;
export type GroupKind = (typeof GROUP_KINDS)[number];
export const GROUP_ATTRIBUTES = [
  'customer_type',
  'tier',
  'industry',
  'province',
  'country',
  'city',
  'postal_code',
  'team',
] as const;
export type GroupAttribute = (typeof GROUP_ATTRIBUTES)[number];
export const LISTED = ['customer_type', 'tier', 'industry', 'province'] as const;
export type ListedAttribute = (typeof LISTED)[number];
export const isListed = (attribute: GroupAttribute): attribute is ListedAttribute =>
  (LISTED as readonly string[]).includes(attribute);

export interface Condition {
  attribute: GroupAttribute;
  op: 'in' | 'not_in';
  values: string[];
}
export interface ConditionSet {
  all: Condition[];
}
export interface GroupRule {
  any: ConditionSet[];
}

export interface CustomerGroup {
  id: string;
  key: string;
  name: string;
  kind: GroupKind;
  rule: GroupRule;
  version: number;
  membership_current: boolean;
  members?: number;
  created_at: string;
  updated_at: string;
}

export interface GroupAccount {
  account_id: string;
  name: string;
  source: 'rule' | 'include' | 'exclude';
}

export interface GroupPreview {
  total: number;
  items: { account_id: string; name: string }[];
}

export const GROUP_KEY = /^[a-z0-9_]{1,40}$/u;
export const MAX_VALUES = 50;

export const newCondition = (): Condition => ({ attribute: 'province', op: 'in', values: [] });
export const newSet = (): ConditionSet => ({ all: [newCondition()] });

/** Typed values: split on Latin or Persian commas and new lines, trimmed, without repeats. */
export function readValues(text: string): string[] {
  const values = toLatinDigits(text)
    .split(/[,،\n]/u)
    .map((value) => value.trim())
    .filter(Boolean);
  return [...new Set(values)].slice(0, MAX_VALUES);
}

/** The rule to send, or null when a condition has no value. */
export function completeRule(rule: GroupRule): GroupRule | null {
  const any = rule.any.filter((set) => set.all.length > 0);
  const complete = any.every((set) => set.all.every((item) => item.values.length > 0));
  return complete ? { any } : null;
}

/** Whether the group is a manual one and so has no rule to edit. */
export const ruleless = (kind: GroupKind) => kind === 'manual';
