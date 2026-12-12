// Deal pages (T-541): the API's board and deal shapes, the board's client-side filters, the local
// card move shown while the API decides, and the sentences for the guard's refusals. Moves go only
// through POST /deals/{id}/transitions (AGENTS §4); nothing here changes a stage on its own.
import type { MessageKey } from '@lavin/i18n';

export interface DealCard {
  id: string;
  title: string;
  amount: number | null;
  owner_id: string | null;
  stage_id: string;
  pipeline_version: number;
  allowed_targets: string[];
  version: number;
}

export interface DealColumn {
  id: string;
  name: string;
  probability: number;
  outcome: 'won' | 'lost' | null;
  deals: DealCard[];
}

export interface DealBoard {
  id: string;
  name: string;
  version: number;
  columns: DealColumn[];
}

export interface Deal {
  id: string;
  title?: string;
  amount: number | null;
  stage_id: string;
  pipeline_key: string;
  pipeline_version: number;
  lost_reason?: string;
  expected_close?: string;
  forecast_category?: string;
  contact_id: string | null;
  account_id: string | null;
  owner_id: string | null;
  version: number;
  created_at: string;
}

export interface PipelineItem {
  key: string;
  name: string;
}

export interface BoardFilter {
  q: string;
  mine: boolean;
}

/** Cards that match the search (title, Persian letters normalised by the API) and "mine only". */
export function visibleDeals(cards: DealCard[], filter: BoardFilter, meId?: string) {
  const query = filter.q.trim().toLowerCase();
  return cards.filter(
    (card) =>
      (!query || card.title.toLowerCase().includes(query)) &&
      (!filter.mine || (meId !== undefined && card.owner_id === meId)),
  );
}

export function findCard(board: DealBoard, dealId: string) {
  for (const column of board.columns) {
    const card = column.deals.find((item) => item.id === dealId);
    if (card) return card;
  }
  return undefined;
}

/** The board with the card shown on its new stage (the API's answer replaces it either way). */
export function moveCard(board: DealBoard, dealId: string, stageId: string): DealBoard {
  const card = findCard(board, dealId);
  if (!card) return board;
  return {
    ...board,
    columns: board.columns.map((column) => ({
      ...column,
      deals:
        column.id === stageId
          ? [{ ...card, stage_id: stageId }, ...column.deals.filter((item) => item.id !== dealId)]
          : column.deals.filter((item) => item.id !== dealId),
    })),
  };
}

const REFUSALS: Readonly<Record<string, MessageKey>> = {
  stage_jump_not_allowed: 'crm.deal.refused.stage_jump_not_allowed',
  deal_closed: 'crm.deal.refused.deal_closed',
  unknown_stage: 'crm.deal.refused.unknown_stage',
  lost_reason_required: 'crm.deal.refused.lost_reason_required',
  note_required: 'crm.deal.refused.note_required',
  pipeline_missing: 'crm.deal.refused.pipeline_missing',
};

/** The sentence for a refused move: the guard's reason, a stale card, or a generic error. */
export function refusalKey(outcome: { status: number; detail?: string }): MessageKey {
  if (outcome.status === 412) return 'crm.problem.stale';
  if (outcome.status === 404 || outcome.status === 403) return 'common.forbidden';
  return (outcome.detail && REFUSALS[outcome.detail]) || 'common.error';
}

/** What a move still needs from the person before it is sent. */
export function moveNeeds(column: DealColumn | undefined, card: DealCard | undefined) {
  if (!column || !card || !card.allowed_targets.includes(column.id)) return null;
  return column.outcome === 'lost' ? ('lost_reason' as const) : null;
}

/** T-504: the forecast categories a deal owner picks from; none counts as pipeline. */
export const FORECAST_CATEGORIES = ['commit', 'best_case', 'pipeline', 'omitted'] as const;

export interface DealEntry {
  title: string;
  amount: string;
  contact_id: string;
  account_id: string;
  /** The expected close day as YYYY-MM-DD, or empty. */
  expected_close: string;
  forecast_category: string;
}

/** The local day (YYYY-MM-DD) of an instant the date picker gives, in `timeZone`. */
export function dayOf(instant: string, timeZone = 'Asia/Tehran') {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(instant));
}

/** The amount typed in the form: empty is none; Persian digits and separators are accepted. */
export function readAmount(text: string, toLatin: (value: string) => string) {
  const value = toLatin(text).replace(/[,٬\s]/gu, '');
  if (value === '') return null;
  if (!/^\d{1,15}(\.\d{1,2})?$/u.test(value)) return 'invalid' as const;
  return Number(value);
}

/** The body of a create (all given fields) or an edit (only what changed, `null` clears). */
export function dealBody(
  entry: DealEntry,
  amount: number | null,
  base?: Deal,
): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    title: entry.title.trim(),
    amount,
    contact_id: entry.contact_id || null,
    account_id: entry.account_id || null,
    expected_close: entry.expected_close || null,
    forecast_category: entry.forecast_category || null,
  };
  if (!base)
    return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null));
  const current: Record<string, unknown> = {
    title: base.title ?? '',
    amount: base.amount,
    contact_id: base.contact_id,
    account_id: base.account_id,
    expected_close: base.expected_close ?? null,
    forecast_category: base.forecast_category ?? null,
  };
  return Object.fromEntries(
    Object.entries(fields).filter(([key, value]) => value !== current[key]),
  );
}
