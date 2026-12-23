'use client';
// One touchpoint (T-326): channel, stage, Jalali time, target account/chat, content, segment, UTM
// and its short links. Names come from the lists the page loaded; an id the caller cannot see stays
// unnamed rather than guessed.
import type { MessageKey } from '@lavin/i18n';
import { formatDate } from '@lavin/i18n';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import type { CampaignPageData } from './campaign-data.ts';
import { CHANNELS, type ShortLink, type Touchpoint } from './campaign-model.ts';
import { ShortLinks } from './ShortLinks.tsx';

export interface TouchpointItemProps {
  campaignId: string;
  touchpoint: Touchpoint;
  links: ShortLink[];
  names: Pick<CampaignPageData, 'accounts' | 'drafts' | 'segments'>;
  canEdit: boolean;
  onDone: () => void;
}

const STATUSES = new Set(['planned', 'scheduled', 'running', 'done', 'failed', 'cancelled']);
export const channelKey = (channel: string) =>
  ((CHANNELS as readonly string[]).includes(channel)
    ? `calendar.channel.${channel}`
    : 'calendar.channel.manual') as MessageKey;

function Facts({ touchpoint, names }: Pick<TouchpointItemProps, 'touchpoint' | 'names'>) {
  const t = useT();
  const account = names.accounts.find((item) => item.id === touchpoint.channel_account_id);
  const draft = names.drafts.find((item) => item.id === touchpoint.content_draft_id);
  const segment = names.segments.find(
    (item) => item.segment_version_id === touchpoint.segment_version_id,
  );
  const utm = Object.entries(touchpoint.utm)
    .map(([part, value]) => `utm_${part}=${value}`)
    .join(' · ');
  const fact = (label: MessageKey, value: string, dir: 'ltr' | 'auto' = 'auto') => (
    <p className="text-sm">
      {t(label)}: <bdi dir={dir}>{value}</bdi>
    </p>
  );
  return (
    <>
      {touchpoint.channel_account_id
        ? fact('marketing.touchpoint.account', account?.display_name ?? t('marketing.hidden'))
        : null}
      {touchpoint.chat_id ? fact('marketing.touchpoint.chat', touchpoint.chat_id, 'ltr') : null}
      {touchpoint.content_draft_id
        ? fact('marketing.touchpoint.content', draft?.title ?? t('marketing.hidden'))
        : null}
      {touchpoint.segment_version_id
        ? fact('marketing.touchpoint.segment', segment?.name ?? t('marketing.hidden'))
        : null}
      {utm ? fact('marketing.touchpoint.utm', utm, 'ltr') : null}
    </>
  );
}

export function TouchpointItem(props: TouchpointItemProps) {
  const t = useT();
  const locale = useLocale();
  const { touchpoint } = props;
  const status = STATUSES.has(touchpoint.status) ? touchpoint.status : 'planned';
  return (
    <li
      data-testid="touchpoint"
      className="flex flex-col gap-2 rounded-control border border-line bg-surface p-3"
    >
      <p className="font-semibold">
        {t(channelKey(touchpoint.channel))} ·{' '}
        {t(`marketing.touchpoint.status.${status}` as MessageKey)} ·{' '}
        {touchpoint.scheduled_at
          ? formatDate(new Date(touchpoint.scheduled_at), { locale, withTime: true })
          : t('marketing.touchpoint.unscheduled')}
      </p>
      <Facts touchpoint={touchpoint} names={props.names} />
      {touchpoint.error ? (
        <p role="alert" className="text-sm text-danger-600" dir="auto">
          {touchpoint.error}
        </p>
      ) : null}
      <ShortLinks
        campaignId={props.campaignId}
        touchpointId={touchpoint.id}
        links={props.links}
        canEdit={props.canEdit}
        onDone={props.onDone}
      />
    </li>
  );
}
