// Best times to publish (T-528, PRD §4 P1 «انتشار هوشمند»): the scheduler's hint beside the calendar
// from `GET /marketing/publish-slots` — each suggested time in the tenant's zone with the evidence
// behind it, or the organisation's default times and why. Channels are links, so the hint works
// without script.
import {
  formatDate,
  formatNumber,
  type Locale,
  type MessageKey,
  type Translate,
} from '@lavin/i18n';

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

function Evidence(props: { item: PublishSlots['items'][number]; t: Translate; locale: Locale }) {
  const { item, t, locale } = props;
  if (item.rate === null) return <span>{t('calendar.publishHint.default')}</span>;
  const number = (value: number) => formatNumber(value, locale);
  return (
    <span>
      {t('calendar.publishHint.evidence', {
        rate: number(ratePercent(item.rate)),
        samples: number(item.samples),
        clicks: number(item.clicks),
        impressions: number(item.impressions),
      })}
    </span>
  );
}

interface HintProps {
  data: PublishSlots;
  t: Translate;
  locale: Locale;
  hrefOf: (channel: HintChannel) => string;
}

function ChannelLinks({ data, t, hrefOf }: HintProps) {
  return (
    <nav aria-label={t('calendar.publishHint.channels')} className="flex flex-wrap gap-2">
      {HINT_CHANNELS.map((channel) => (
        <a
          key={channel}
          href={hrefOf(channel)}
          aria-current={channel === data.channel ? 'page' : undefined}
          className={`rounded-control border border-line px-2 py-1 text-sm ${channel === data.channel ? 'bg-brand-600 text-white' : ''}`}
        >
          {t(`channels.provider.${channel}` as MessageKey)}
        </a>
      ))}
    </nav>
  );
}

function SlotList({ data, t, locale }: HintProps) {
  if (data.items.length === 0) return <p>{t('calendar.publishHint.none')}</p>;
  return (
    <ol className="flex flex-col gap-2">
      {data.items.map((item) => (
        <li key={item.at} className="flex flex-col">
          <time dateTime={item.at} className="font-medium">
            {t(`organization.weekday.${item.weekday}` as MessageKey)}{' '}
            {formatDate(new Date(item.at), { locale, timeZone: data.time_zone, withTime: true })}
          </time>
          <Evidence item={item} t={t} locale={locale} />
        </li>
      ))}
    </ol>
  );
}

export function PublishHint(props: HintProps) {
  const { data, t, locale } = props;
  return (
    <section
      aria-labelledby="publish-hint"
      className="flex flex-col gap-3 rounded-control border border-line p-4"
    >
      <h2 id="publish-hint" className="font-semibold">
        {t('calendar.publishHint.title')}
      </h2>
      <ChannelLinks {...props} />
      {data.reason === 'not_enough_data' && (
        <p role="note">
          {t('calendar.publishHint.notEnoughData', {
            days: formatNumber(data.lookback_days, locale),
            min: formatNumber(data.min_samples, locale),
          })}
        </p>
      )}
      <SlotList {...props} />
    </section>
  );
}
