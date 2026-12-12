// Production sampling (T-524, PRD EVL-008): which production exchanges become EVAL samples, and
// their redaction on the way in. The first rule whose given fields all match a call decides: the
// call is sampled with the rule's probability while the rule has fewer than its daily maximum of
// samples today (UTC). Samples keep no PII: phone numbers, national ids, cards and emails are
// masked (`maskPii`), and any other long digit run (account numbers, IBANs) is replaced.
import type { Queryable } from '@lavin/events';
import { maskPii, type SamplingRule } from '@lavin/settings';

export const PRODUCTION_FEATURE = 'feature.eval.production';

export interface Cohort {
  purpose: string | null;
  channel: string;
  team_id: string | null;
}

export interface ExchangeInput extends Cohort {
  trace_id: string;
  question: string;
  answer: string;
  model_version: string;
  prompt_version_id: string | null;
  answered_at: Date;
}

const DIGIT = '[0-9۰-۹٠-٩]';
const LONG_NUMBER = new RegExp(
  `(?<![0-9A-Za-z۰-۹٠-٩])(?:IR)?${DIGIT}(?:[ -]?${DIGIT}){7,}(?![0-9A-Za-z۰-۹٠-٩])`,
  'giu',
);

/** The text with PII masked and long numbers removed: what a sample may keep. */
export const redactSample = (text: string) => maskPii(text).text.replace(LONG_NUMBER, '[number]');

const matches = (rule: SamplingRule, call: Cohort) =>
  (rule.purpose === undefined || rule.purpose === call.purpose) &&
  (rule.channel === undefined || rule.channel === call.channel) &&
  (rule.team_id === undefined || rule.team_id === call.team_id);

const ruleOf = (rules: SamplingRule[], call: Cohort) =>
  rules.findIndex((rule) => matches(rule, call));

/** The calls to sample, given each rule's samples so far today (`today`, by rule index). */
export function pickSamples<T extends Cohort>(
  calls: T[],
  input: { rules: SamplingRule[]; today: number[]; random: () => number },
): T[] {
  const counts = input.rules.map((_, index) => input.today[index] ?? 0);
  return calls.filter((call) => {
    const index = ruleOf(input.rules, call);
    const rule = input.rules[index];
    if (!rule || (counts[index] ?? 0) >= rule.daily_max) return false;
    if (input.random() >= rule.rate) return false;
    counts[index] = (counts[index] ?? 0) + 1;
    return true;
  });
}

/** Today's (UTC) samples of the tenant counted by the rule that took them. */
async function todayByRule(db: Queryable, tenantId: string, rules: SamplingRule[]) {
  const { rows } = await db.query<Cohort & { count: number }>(
    `SELECT purpose, channel, team_id, count(*)::int AS count FROM eval.production_sample
      WHERE tenant_id = $1 AND sampled_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
      GROUP BY purpose, channel, team_id`,
    [tenantId],
  );
  const counts = rules.map(() => 0);
  for (const row of rows) {
    const index = ruleOf(rules, row);
    if (index >= 0) counts[index] = (counts[index] ?? 0) + row.count;
  }
  return counts;
}

/** Samples the exchanges by the rules and stores the sampled ones redacted; returns how many. */
export async function sampleExchanges(
  db: Queryable,
  input: { tenantId: string; rules: SamplingRule[]; random: () => number },
  exchanges: ExchangeInput[],
) {
  if (exchanges.length === 0 || input.rules.length === 0) return 0;
  const today = await todayByRule(db, input.tenantId, input.rules);
  const picked = pickSamples(exchanges, { ...input, today }).map((exchange) => ({
    ...exchange,
    question: redactSample(exchange.question),
    answer: redactSample(exchange.answer),
  }));
  if (picked.length === 0) return 0;
  await db.query(
    `INSERT INTO eval.production_sample (tenant_id, trace_id, purpose, channel, team_id,
       model_version, prompt_version_id, question, answer, answered_at)
     SELECT $1, s.trace_id, s.purpose, s.channel, s.team_id, s.model_version, s.prompt_version_id,
            s.question, s.answer, s.answered_at
       FROM jsonb_to_recordset($2::jsonb) AS s(trace_id uuid, purpose text, channel text,
            team_id uuid, model_version text, prompt_version_id uuid, question text, answer text,
            answered_at timestamptz)
     ON CONFLICT (trace_id) DO NOTHING`,
    [input.tenantId, JSON.stringify(picked)],
  );
  return picked.length;
}
