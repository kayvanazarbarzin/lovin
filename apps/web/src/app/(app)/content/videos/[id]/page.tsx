// Video editor page (T-556, ADR-013 §1): one project with its tracks, renders and preview player.
// Uploaders edit and render; others with `content.asset.view` in the unit read it. A project
// outside the caller's scope, or with `feature.content.video_edit` off, is "not found".
import { notFound } from 'next/navigation';
import type { Asset } from '../../../../../features/content/asset-model.ts';
import { VideoEditor } from '../../../../../features/content/VideoEditor.tsx';
import type { RenderJob, VideoProject } from '../../../../../features/content/video-model.ts';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../lib/api-call.ts';
import { getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function VideoProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const t = await getT();
  const session = await requireSession(`/content/videos/${id}`);
  const [project, renders, assets, me] = await Promise.all([
    apiFetch(session, `/video-projects/${id}`),
    apiFetch(session, `/video-projects/${id}/render-jobs`),
    apiFetch(session, '/assets'),
    loadMe(),
  ]);
  if (project.status === 403) return <Forbidden title="video.title" />;
  if (project.status === 404) notFound();
  if (!project.ok || !renders.ok || !assets.ok) throw new Error(`video project: ${project.status}`);
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('video.editor')}</h1>
      <a className="text-sm underline" href="/content/videos">
        {t('video.back')}
      </a>
      <VideoEditor
        project={(await project.json()) as VideoProject}
        renders={((await renders.json()) as { items: RenderJob[] }).items}
        assets={((await assets.json()) as { items: Asset[] }).items}
        canEdit={Boolean(me?.permissions['content.asset.upload'])}
      />
    </main>
  );
}
