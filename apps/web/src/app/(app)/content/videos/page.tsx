// Video projects (T-556, ADR-013 §1): the newest projects in the caller's `content.asset.view`
// scope, and a new project in a unit that has a brand for those who may upload. The API answers
// 404 FEATURE_DISABLED while `feature.content.video_edit` is off.
import type { Brand } from '../../../../features/content/brand-model.ts';
import type { VideoSummary } from '../../../../features/content/video-model.ts';
import { VideoProjectsView } from '../../../../features/content/VideoProjectsView.tsx';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function VideoProjectsPage() {
  const t = await getT();
  const session = await requireSession('/content/videos');
  const me = await loadMe();
  const canEdit = Boolean(me?.permissions['content.asset.upload']);
  const [list, brands] = await Promise.all([
    apiFetch(session, '/video-projects'),
    canEdit ? apiFetch(session, '/brands') : null,
  ]);
  if (list.status === 403) return <Forbidden title="video.title" />;
  const body = (await list.json().catch(() => ({}))) as { items?: VideoSummary[]; code?: string };
  if (body.code === 'FEATURE_DISABLED') return <p className="p-6">{t('video.featureOff')}</p>;
  if (!list.ok || !body.items) throw new Error(`video projects: ${list.status}`);
  const units = brands?.ok ? ((await brands.json()) as { items: Brand[] }).items : [];
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('video.title')}</h1>
      <p className="text-sm">{t('video.intro')}</p>
      <VideoProjectsView projects={body.items} brands={units} canEdit={canEdit} />
    </main>
  );
}
