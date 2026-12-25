// The task flow report (T-613): the shape of `GET /reports/tasks/flow`, the page's address (board,
// first and last day) and how a duration reads. Pure, unit-tested.
import type { Locale, Translate } from '@lavin/i18n';
import { nextDayStart, readFilters } from '../analytics/dashboard-model.ts';

export interface FlowStats {
  avg_seconds: number;
  p50_seconds: number;
  p85_seconds: number;
}

export interface FlowReport {
  board_id: string;
  from: string;
  /** Exclusive. */
  to: string;
  completed: number;
  lead_time: FlowStats | null;
  cycle_time: FlowStats | null;
  by_team: {
    team_id: string | null;
    team_name: string | null;
    completed: number;
    lead_time: FlowStats;
    cycle_time: FlowStats;
  }[];
  by_column: { column_id: string; name: string; samples: number; avg_seconds: number | null }[];
}

export interface BoardOption {
  id: string;
  name: string;
}

export interface FlowSelection {
  board?: string;
  /** UTC instants of the first and the last chosen day. */
  from?: string;
  to?: string;
}

type SearchParams = Record<string, string | string[] | undefined>;

/** The page's address as a selection; a day that is no date is ignored. */
export function readSelection(params: SearchParams): FlowSelection {
  const { from, to } = readFilters(params);
  const board = params['board'];
  return {
    ...(typeof board === 'string' ? { board } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

/** The chosen board, else the first one. */
export const pickBoard = (boards: BoardOption[], id: string | undefined) =>
  boards.find((board) => board.id === id) ?? boards[0];

export function pageHref(selection: FlowSelection) {
  const query = new URLSearchParams({ ...selection }).toString();
  return query ? `/analytics/tasks?${query}` : '/analytics/tasks';
}

/** The API query: its period ends before `to`, so the last day is sent as the start of the next. */
export function apiQuery(board: string, { from, to }: FlowSelection) {
  return new URLSearchParams({
    board_id: board,
    ...(from ? { from } : {}),
    ...(to ? { to: nextDayStart(to) } : {}),
  }).toString();
}

type Part = [amount: number, unit: 'day' | 'hour' | 'minute'];

function parts(minutes: number): Part[] {
  if (minutes < 1440)
    return [
      [Math.floor(minutes / 60), 'hour'],
      [minutes % 60, 'minute'],
    ];
  const hours = Math.round(minutes / 60);
  return [
    [Math.floor(hours / 24), 'day'],
    [hours % 24, 'hour'],
  ];
}

/** «۲ روز و ۳ ساعت»: the two largest units, a zero one left out. */
export function durationText(seconds: number, t: Translate, locale: Locale): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return t('taskFlow.underMinute');
  const tag = locale === 'fa' ? 'fa-IR' : 'en-US';
  const texts = parts(minutes)
    .filter(([amount]) => amount > 0)
    .map(([amount, unit]) =>
      new Intl.NumberFormat(tag, { style: 'unit', unit, unitDisplay: 'long' }).format(amount),
    );
  return new Intl.ListFormat(tag, { type: 'unit', style: 'long' }).format(texts);
}
