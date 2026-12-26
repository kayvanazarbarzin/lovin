'use client';
// One publication target of a draft (T-572): channel, chat, the instant it goes out (its own time or
// the review's), state, receipt, failure and evidence; for publishers a scheduled target's own
// time can be changed or cleared, and a manual or failed one shows its handoff.
import { formatDate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { retimePublication } from '../../app/(app)/content/drafts/publication-actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { PublicationHandoff } from './PublicationHandoff.tsx';
import {
  canRetime,
  effectiveTime,
  needsEvidence,
  ownTime,
  providerKey,
  PUBLICATION_PROBLEMS,
  type CardFile,
  type Publication,
  type Review,
} from './publication-model.ts';
import { PublishTimeFields } from './PublicationTargetForm.tsx';

export interface PublicationItemProps {
  publication: Publication;
  review: Review | undefined;
  accountName: string | undefined;
  files: CardFile[];
  canPublish: boolean;
  onNotice: (text: string) => void;
}

function When(props: PublicationItemProps) {
  const t = useT();
  const locale = useLocale();
  const at = effectiveTime(props.publication, props.review);
  if (!at) return <span className="text-sm text-muted">{t('publication.time.none')}</span>;
  const source = props.publication.publish_at ? 'publication.time.own' : 'publication.time.review';
  return (
    <span className="text-sm">
      {t('publication.time.at', { time: formatDate(new Date(at), { locale, withTime: true }) })} ·{' '}
      {t(source)}
    </span>
  );
}

function Outcome({ publication }: { publication: Publication }) {
  const t = useT();
  const locale = useLocale();
  const evidence = publication.evidence;
  return (
    <>
      {publication.provider_ref ? (
        <span className="text-sm">
          {t('publication.receipt')} <bdi dir="ltr">{publication.provider_ref}</bdi>
        </span>
      ) : null}
      {evidence ? (
        <span className="text-sm">
          {t('publication.evidence.recorded', {
            time: formatDate(new Date(evidence.at), { locale, withTime: true }),
          })}{' '}
          {evidence.url ? (
            <a className="underline" href={evidence.url} rel="noopener noreferrer" target="_blank">
              {t('publication.evidence.open')}
            </a>
          ) : null}
        </span>
      ) : null}
      {publication.error ? (
        <span className="text-sm text-danger-600">
          {t('publication.error')} <bdi dir="ltr">{publication.error}</bdi>
        </span>
      ) : null}
    </>
  );
}

function Retime(props: PublicationItemProps) {
  const t = useT();
  const router = useRouter();
  const [day, setDay] = useState('');
  const [time, setTime] = useState('10:00');
  const [busy, setBusy] = useState(false);
  // The saved version counts at once: a second change before the refresh lands is no 412.
  const [saved, setSaved] = useState(0);
  const save = async (clear: boolean) => {
    const at = clear ? { ok: true as const, value: null } : ownTime(day, time);
    if (!at.ok || (!clear && !at.value))
      return props.onNotice(t('publication.problem.VALIDATION_FAILED'));
    setBusy(true);
    const version = Math.max(props.publication.version, saved);
    const outcome = await settled(retimePublication(props.publication.id, version, at.value));
    setBusy(false);
    if (!outcome.ok) return props.onNotice(t(problemKey(PUBLICATION_PROBLEMS, outcome)));
    setSaved(outcome.value.version);
    props.onNotice(t('publication.retimed'));
    router.refresh();
  };
  return (
    <div className="flex flex-wrap items-end gap-3">
      <PublishTimeFields day={day} time={time} onDay={setDay} onTime={setTime} />
      <Button disabled={busy} onClick={() => void save(false)}>
        {t('publication.retime')}
      </Button>
      {props.publication.publish_at ? (
        <Button variant="secondary" disabled={busy} onClick={() => void save(true)}>
          {t('publication.clearTime')}
        </Button>
      ) : null}
    </div>
  );
}

export function PublicationItem(props: PublicationItemProps) {
  const t = useT();
  const { publication } = props;
  const channel = props.accountName ?? t(providerKey(publication.provider));
  return (
    <li className="flex flex-col gap-2 border-b border-line py-3">
      <span className="text-sm">
        <bdi>{channel}</bdi> · <bdi dir="ltr">{publication.chat_id}</bdi> ·{' '}
        <strong>{t(`publication.status.${publication.status}`)}</strong>
        {publication.method ? ` · ${t(`publication.method.${publication.method}`)}` : ''}
      </span>
      <When {...props} />
      <Outcome publication={publication} />
      {props.canPublish && canRetime(publication) ? <Retime {...props} /> : null}
      {needsEvidence(publication) ? (
        <PublicationHandoff
          publication={publication}
          files={props.files}
          canPublish={props.canPublish}
          onNotice={props.onNotice}
        />
      ) : null}
    </li>
  );
}
