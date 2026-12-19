'use client';
// Publications of a draft (T-572, PRD MKT-007/CNT-014): every target of its reviews with its state,
// and for holders of `content.draft.publish` while a review is open a form for a new target. The
// worker posts natively or hands over for manual posting; while a target is being posted the page
// refreshes itself every few seconds.
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useT } from '../shell/LocaleProvider.tsx';
import { PublicationItem } from './PublicationItem.tsx';
import type { PublicationData } from './publication-load.ts';
import {
  imageRenders,
  isInFlight,
  openReview,
  publishAccounts,
  type Publication,
} from './publication-model.ts';
import { PublicationTargetForm } from './PublicationTargetForm.tsx';
import type { Render } from './template-model.ts';

const REFRESH_MS = 3_000;

export interface DraftPublicationsProps {
  draftId: string;
  data: PublicationData;
  renders: Render[];
  canPublish: boolean;
}

function useRefreshWhileInFlight(publications: Publication[]) {
  const router = useRouter();
  const inFlight = isInFlight(publications);
  useEffect(() => {
    if (!inFlight) return undefined;
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [inFlight, router]);
}

function NewTarget(props: DraftPublicationsProps & { onNotice: (text: string) => void }) {
  const t = useT();
  if (!props.canPublish) return null;
  const review = openReview(props.data.reviews);
  if (!review) return <p className="text-sm text-muted">{t('publication.noOpenReview')}</p>;
  return (
    <PublicationTargetForm
      draftId={props.draftId}
      accounts={publishAccounts(props.data.accounts)}
      renders={imageRenders(props.renders, review.version_number)}
      onNotice={props.onNotice}
    />
  );
}

export function DraftPublications(props: DraftPublicationsProps) {
  const t = useT();
  const [notice, setNotice] = useState('');
  const { publications, reviews, accounts, cardFiles } = props.data;
  useRefreshWhileInFlight(publications);
  const reviewOf = new Map(reviews.map((review) => [review.id, review]));
  const names = new Map(accounts.map((account) => [account.id, account.display_name]));
  return (
    <section aria-labelledby="draft-publications" className="flex flex-col gap-3">
      <h2 id="draft-publications" className="text-lg font-semibold">
        {t('publication.title')}
      </h2>
      <NewTarget {...props} onNotice={setNotice} />
      <p role="status" aria-live="polite">
        {notice}
      </p>
      {publications.length === 0 ? (
        <p className="text-sm text-muted">{t('publication.empty')}</p>
      ) : (
        <ul aria-label={t('publication.title')}>
          {publications.map((publication) => (
            <PublicationItem
              key={publication.id}
              publication={publication}
              review={reviewOf.get(publication.review_id)}
              accountName={names.get(publication.account_id)}
              files={cardFiles[publication.task_id ?? ''] ?? []}
              canPublish={props.canPublish}
              onNotice={setNotice}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
