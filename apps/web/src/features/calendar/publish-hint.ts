// The scheduler hint's data and pure helpers (T-528), apart from the JSX so unit tests can load
// them without a JSX transform.

export const HINT_CHANNELS = ['telegram', 'bale', 'rubika', 'email'] as const;
export type HintChannel = (typeof HINT_CHANNELS)[number];

export interface PublishSlots {
  channel: HintChannel;
  time_zone: string;
  source: 'data' | 'default';
  reason: 'not_enough_data' | null;
  lookback_days: number;
  min_samples: number;
  items: {
    at: string;
    weekday: number;
    hour: number;
    rate: number | null;
    samples: number;
    clicks: number;
    impressions: number;
  }[];
}

/** The `?hint=` channel, else Telegram. */
export const readHintChannel = (value: unknown): HintChannel =>
  HINT_CHANNELS.find((channel) => channel === value) ?? 'telegram';

/** Rate 0–1 as a percentage with at most one decimal. */
export const ratePercent = (rate: number) => Math.round(rate * 1000) / 10;
