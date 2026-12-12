// AI quality dashboard view model (T-524 cohorts, T-525 drift and token usage): the API shapes the
// page reads and the small formatting rules shared by its tables.
import { isMessageKey, type MessageKey } from '@lavin/i18n';

export interface DriftRow {
  channel: string;
  purpose: string | null;
  current_mean: number | null;
  current_samples: number;
  baseline_mean: number | null;
  baseline_samples: number;
  drop: number | null;
  drifting: boolean;
}

export interface Drift {
  threshold: number;
  window_days: number;
  baseline_days: number;
  min_samples: number;
  items: DriftRow[];
}

export interface Cohort {
  purpose: string | null;
  channel: string;
  team_name: string | null;
  model_version: string;
  prompt_version: number | null;
  samples: number;
  judged: number;
  passed: number;
  mean_score: number | null;
}

export interface Usage {
  day: string;
  purpose: string | null;
  channel: string | null;
  team_name: string | null;
  calls: number;
  input_tokens: number;
  output_tokens: number;
}

/** The message key naming a channel: a provider's name, the in-app assistant, else none. */
export function channelKey(channel: string | null): MessageKey | null {
  if (channel === null) return 'eval.quality.internal';
  if (channel === 'app') return 'eval.quality.app';
  const key = `channels.provider.${channel}`;
  return isMessageKey(key) ? key : null;
}

/** Status of a cohort's drift row: drifting, normal, or not enough judged samples yet. */
export function driftStatus(row: DriftRow): MessageKey {
  if (row.drop === null) return 'eval.quality.status.thin';
  return row.drifting ? 'eval.quality.status.drifting' : 'eval.quality.status.normal';
}

/** A 0–1 score as a whole percentage, or null. */
export const percent = (score: number | null) => (score === null ? null : Math.round(score * 100));

/** A tenant-local calendar day (YYYY-MM-DD) as a Date at its noon UTC, safe for Jalali display. */
export const dayDate = (day: string) => new Date(`${day}T12:00:00Z`);
