// Sales funnel and win/loss of one pipeline (SALE-009, T-111), from deal groups counted in SQL
// within the caller's scope. Each group is read with the pipeline version its deals pinned, so a
// stage's outcome and probability are the ones the deals were moved under; a stage a later version
// removed still shows while deals hold it, as on the deal board.
import type { Access } from '@lavin/authz';
import { labelIn, type LabelLocale, type Pipeline, type PipelineStage } from '@lavin/settings';

/** Deals of one pipeline counted per (pinned version, stage, lost reason). */
export interface DealGroup {
  version: number;
  stage: string;
  lostReason: string | null;
  deals: number;
  amount: number;
}

export interface ReportInput {
  published: Pipeline;
  version: number;
  pinned: Map<number, Pipeline>;
  groups: DealGroup[];
}

/** Which aggregated fields the caller may see: a field policy on a deal field hides its totals. */
export interface Visible {
  amount: boolean;
  lostReason: boolean;
}

export function visibleFields(access: Access): Visible {
  const rules = Object.hasOwn(access.redactions, 'crm.deal')
    ? access.redactions['crm.deal']
    : undefined;
  const visible = (field: string) => !rules || !Object.hasOwn(rules, field);
  return { amount: visible('amount'), lostReason: visible('lost_reason') };
}

const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

function stageOf(input: ReportInput, group: DealGroup): PipelineStage | undefined {
  const find = (pipeline?: Pipeline) => pipeline?.stages.find((stage) => stage.id === group.stage);
  return find(input.pinned.get(group.version)) ?? find(input.published);
}

/** Published stages first, then stages only older versions still hold. */
function columns(input: ReportInput) {
  const stages = new Map(input.published.stages.map((stage) => [stage.id, stage]));
  for (const group of input.groups) {
    const stage = stageOf(input, group);
    if (stage && !stages.has(stage.id)) stages.set(stage.id, stage);
  }
  return [...stages.values()];
}

interface Sum {
  deals: number;
  amount: number;
  weighted: number;
}

const empty = (): Sum => ({ deals: 0, amount: 0, weighted: 0 });

function add(sum: Sum, group: DealGroup, probability: number) {
  sum.deals += group.deals;
  sum.amount += group.amount;
  sum.weighted += (group.amount * probability) / 100;
}

/** Pipeline and stage names in `locale` (T-352). */
export function funnelReport(input: ReportInput, visible: Visible, locale: LabelLocale) {
  const byStage = new Map<string, Sum>();
  const open = empty();
  for (const group of input.groups) {
    const stage = stageOf(input, group);
    if (!stage) continue;
    const sum = byStage.get(stage.id) ?? empty();
    byStage.set(stage.id, sum);
    add(sum, group, stage.probability);
    if (!stage.outcome) add(open, group, stage.probability);
  }
  const money = (sum: Sum) =>
    visible.amount ? { amount: round(sum.amount), weighted_amount: round(sum.weighted) } : {};
  return {
    pipeline_key: input.published.key,
    name: labelIn(input.published.name, locale),
    version: input.version,
    stages: columns(input).map(({ id, name, probability, outcome }) => {
      const sum = byStage.get(id) ?? empty();
      const text = labelIn(name, locale);
      return {
        id,
        name: text,
        probability,
        outcome: outcome ?? null,
        deals: sum.deals,
        ...money(sum),
      };
    }),
    open: { deals: open.deals, ...money(open) },
  };
}

const total = (sum: Sum, visible: Visible) => ({
  deals: sum.deals,
  ...(visible.amount ? { amount: round(sum.amount) } : {}),
});

/** Most deals first, then the larger amount, then the reason text. */
function lostReasons(reasons: Map<string | null, Sum>, visible: Visible) {
  return [...reasons]
    .sort(
      ([reasonA, a], [reasonB, b]) =>
        b.deals - a.deals ||
        b.amount - a.amount ||
        (reasonA ?? '').localeCompare(reasonB ?? '', 'fa'),
    )
    .map(([reason, sum]) => ({ reason, ...total(sum, visible) }));
}

export function winLossReport(input: ReportInput, visible: Visible) {
  const won = empty();
  const lost = empty();
  const reasons = new Map<string | null, Sum>();
  for (const group of input.groups) {
    const outcome = stageOf(input, group)?.outcome;
    if (outcome === 'won') add(won, group, 0);
    if (outcome !== 'lost') continue;
    const reason = reasons.get(group.lostReason) ?? empty();
    reasons.set(group.lostReason, reason);
    add(lost, group, 0);
    add(reason, group, 0);
  }
  const closed = won.deals + lost.deals;
  return {
    pipeline_key: input.published.key,
    version: input.version,
    won: total(won, visible),
    lost: total(lost, visible),
    win_rate: closed ? round(won.deals / closed, 4) : null,
    ...(visible.lostReason ? { lost_reasons: lostReasons(reasons, visible) } : {}),
  };
}
