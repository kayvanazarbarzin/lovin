'use client';
// Renders of a video project (T-556, ADR-013 §2): uploaders queue a 360p preview or the final
// WebM of the saved timeline; the list shows each job's state (checked every few seconds while
// one waits or runs) and why one failed. The newest finished preview plays here; a final video
// lands in the asset library and plays here too.
import { formatDate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useEffect, useState } from 'react';
import { assetLink } from '../../app/(app)/content/assets/actions.ts';
import { listRenders, queueRender } from '../../app/(app)/content/videos/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { isActive, outputOf, type RenderJob } from './video-model.ts';

const POLL_MS = 3_000;
export const RENDER_PROBLEMS = {
  VIDEO_EMPTY: 'video.problem.empty',
  VIDEO_SOURCE_INVALID: 'video.problem.source',
  VIDEO_TOO_LONG: 'video.problem.limitLength',
  VIDEO_TOO_MANY_TRACKS: 'video.problem.limitTracks',
  MEDIA_TOO_LARGE: 'video.problem.tooLarge',
  VIDEO_MINUTES_EXHAUSTED: 'video.problem.minutes',
} as const;

function Player(props: { job: RenderJob }) {
  const t = useT();
  const [url, setUrl] = useState('');
  const assetId = outputOf(props.job);
  useEffect(() => {
    if (!assetId) return;
    void settled(assetLink(assetId)).then((outcome) => setUrl(outcome.ok ? outcome.value.url : ''));
  }, [assetId]);
  if (!url) return null;
  const label = t(props.job.kind === 'preview' ? 'video.previewPlayer' : 'video.finalPlayer');
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="text-sm font-medium">{label}</figcaption>
      <video controls src={url} aria-label={label} className="max-h-[32rem] max-w-full bg-black" />
    </figure>
  );
}

function JobList(props: { jobs: RenderJob[] }) {
  const t = useT();
  const locale = useLocale();
  if (props.jobs.length === 0) return <p className="text-sm">{t('video.noRenders')}</p>;
  return (
    <ul aria-label={t('video.renders')} className="flex flex-col gap-1 text-sm">
      {props.jobs.map((job) => (
        <li key={job.id}>
          {t(`video.render.${job.kind}`)} — {t(`video.status.${job.status}`)}
          {job.error ? ` (${job.error})` : ''} ·{' '}
          {formatDate(new Date(job.created_at), { locale, withTime: true })}
          {job.kind === 'compose' && outputOf(job) ? (
            <>
              {' · '}
              <a className="underline" href="/content/assets?kind=video">
                {t('video.inLibrary')}
              </a>
            </>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function useRenders(projectId: string, initial: RenderJob[]) {
  const [jobs, setJobs] = useState(initial);
  const waiting = jobs.some(isActive);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      void settled(listRenders(projectId)).then(
        (outcome) => outcome.ok && setJobs(outcome.value.items),
      );
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [projectId, waiting]);
  return { jobs, setJobs, waiting };
}

function RenderButtons(props: {
  blocked: boolean;
  dirty: boolean;
  onQueue: (kind: RenderJob['kind']) => Promise<void>;
}) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" disabled={props.blocked} onClick={() => void props.onQueue('preview')}>
        {t('video.preview')}
      </Button>
      <Button type="button" disabled={props.blocked} onClick={() => void props.onQueue('compose')}>
        {t('video.compose')}
      </Button>
      {props.dirty ? <span className="text-sm">{t('video.saveFirst')}</span> : null}
    </div>
  );
}

export function VideoRenders(props: {
  projectId: string;
  renders: RenderJob[];
  canEdit: boolean;
  dirty: boolean;
}) {
  const t = useT();
  const { jobs, setJobs, waiting } = useRenders(props.projectId, props.renders);
  const [notice, setNotice] = useState('');
  const queue = async (kind: RenderJob['kind']) => {
    setNotice('');
    const outcome = await settled(queueRender(props.projectId, kind));
    if (!outcome.ok) return setNotice(t(problemKey(RENDER_PROBLEMS, outcome)));
    setJobs([outcome.value, ...jobs]);
  };
  const latest = (kind: RenderJob['kind']) =>
    jobs.find((job) => job.kind === kind && outputOf(job));
  const preview = latest('preview');
  const final = latest('compose');
  return (
    <section aria-label={t('video.renders')} className="flex flex-col gap-3">
      <h2>{t('video.renders')}</h2>
      {props.canEdit ? (
        <RenderButtons blocked={waiting || props.dirty} dirty={props.dirty} onQueue={queue} />
      ) : null}
      <p role="status" aria-live="polite">
        {notice}
      </p>
      <JobList jobs={jobs} />
      {preview ? <Player key={preview.id} job={preview} /> : null}
      {final ? <Player key={final.id} job={final} /> : null}
    </section>
  );
}
