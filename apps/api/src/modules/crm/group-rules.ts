// Customer group rules (T-537): condition sets on the groupable account attributes. Each condition
// is `in` or `not in` a list; conditions inside a set are ANDed, sets are ORed. A rule compiles to
// one parameterized SQL condition over `sale.crm_record` (accounts), so the preview, the
// recompute of a whole group and the recompute of one account all use the same test.
import { normalizePersian, normalizePostalCode } from '@lavin/i18n';
import { z } from 'zod';
import { DEFAULT_COUNTRY } from './accounts.ts';

export const GROUP_ATTRIBUTES = [
  'customer_type',
  'tier',
  'industry',
  'country',
  'province',
  'city',
  'postal_code',
  'team',
] as const;
export type GroupAttribute = (typeof GROUP_ATTRIBUTES)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Values as the account form stores them: keys, codes, digits; a wrong shape is a 400. */
const VALUE: Record<GroupAttribute, { normalize: (value: string) => string; valid: RegExp }> = {
  customer_type: { normalize: (value) => value, valid: /^[a-z0-9_]{1,40}$/u },
  tier: { normalize: (value) => value, valid: /^[a-z0-9_]{1,40}$/u },
  industry: { normalize: normalizePersian, valid: /^.{1,200}$/u },
  country: { normalize: (value) => value.toUpperCase(), valid: /^[A-Z]{2}$/u },
  province: { normalize: (value) => value, valid: /^[a-z0-9_]{1,40}$/u },
  city: { normalize: normalizePersian, valid: /^.{1,100}$/u },
  // A prefix of the ten-digit postal code.
  postal_code: { normalize: normalizePostalCode, valid: /^\d{1,10}$/u },
  team: { normalize: (value) => value.toLowerCase(), valid: UUID },
};

const condition = z
  .strictObject({
    attribute: z.enum(GROUP_ATTRIBUTES),
    op: z.enum(['in', 'not_in']),
    values: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
  })
  .transform((input, context) => {
    const rule = VALUE[input.attribute];
    const values = [...new Set(input.values.map(rule.normalize))];
    if (values.some((value) => !rule.valid.test(value)))
      context.addIssue({ code: 'custom', message: `invalid ${input.attribute} value` });
    return { ...input, values };
  });

export const groupRule = z.strictObject({
  any: z
    .array(z.strictObject({ all: z.array(condition).min(1).max(10) }))
    .max(10)
    .default([]),
});
export type GroupRule = z.infer<typeof groupRule>;
type Condition = GroupRule['any'][number]['all'][number];

/** The column each attribute reads (of table alias `t`, e.g. `r.`); an account created before
 * T-536 has no country, which means Iran. */
const COLUMN: Record<GroupAttribute, (t: string) => string> = {
  customer_type: (t) => `coalesce(${t}fields->>'customer_type', '')`,
  tier: (t) => `coalesce(${t}fields->>'tier', '')`,
  industry: (t) => `coalesce(${t}fields->>'industry', '')`,
  country: (t) => `upper(coalesce(nullif(${t}fields->>'country', ''), '${DEFAULT_COUNTRY}'))`,
  province: (t) => `coalesce(${t}fields->>'province', '')`,
  city: (t) => `coalesce(${t}fields->>'city', '')`,
  postal_code: (t) => `coalesce(${t}fields->>'postal_code', '')`,
  team: (t) => `coalesce(${t}team_id::text, '')`,
};

export interface SqlCondition {
  text: string;
  values: unknown[];
}

function conditionSql(item: Condition, parameter: number, alias: string): SqlCondition {
  const prefix = item.attribute === 'postal_code';
  const column = COLUMN[item.attribute](alias);
  const test = `${column} ${prefix ? 'LIKE' : '='} ANY ($${parameter}::text[])`;
  const values = prefix ? item.values.map((value) => value + '%') : item.values;
  return { text: item.op === 'in' ? test : `NOT (${test})`, values: [values] };
}

/** The rule as a SQL condition on `sale.crm_record` (aliased `alias`, e.g. `r.`); `first` is the
 * number of its first parameter. */
export function compileRule(rule: GroupRule, first: number, alias = ''): SqlCondition {
  const values: unknown[] = [];
  const sets = rule.any.map((set) => {
    const parts = set.all.map((item) => {
      const sql = conditionSql(item, first + values.length, alias);
      values.push(...sql.values);
      return sql.text;
    });
    return `(${parts.join(' AND ')})`;
  });
  return { text: sets.length ? `(${sets.join(' OR ')})` : 'FALSE', values };
}
