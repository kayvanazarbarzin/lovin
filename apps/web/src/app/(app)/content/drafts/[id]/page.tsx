// One content draft (T-315): editor, channel preview, versions with diff/rollback and comments;
// renders with the brand's templates (T-317); the brandguard result of each reviewed version
// (T-319), shown first so an approver reads it before deciding. A video script links to the
// teleprompter and, for asset uploaders, makes a template video (T-557). Its publications: targets,
// own times and manual handoff evidence (T-572); for analytics viewers, how each published target
// performed (T-604).
// A draft outside the caller's scope is "not found", like the API answers.
import { notFound } from 'next/navigation';
import type { Asset } from '../../../../../features/content/asset-model.ts';
import type { BrandguardCheck } from '../../../../../features/content/brandguard-model.ts';
import type { ContentTargetMetrics } from '../../../../../features/content/content-metric-model.ts';
import {
  canEditDraft,
  type DraftComment,
  type DraftDetail,
  type VersionMeta,
} from '../../../../../features/content/draft-model.ts';
import { DraftBrandguard } from '../../../../../features/content/DraftBrandguard.tsx';
import { DraftMetrics } from '../../../../../features/content/DraftMetrics.tsx';
import { DraftPublications } from '../../../../../features/content/DraftPublications.tsx';
import { DraftRenders } from '../../../../../features/content/DraftRenders.tsx';
import { DraftView } from '../../../../../features/content/DraftView.tsx';
import {
  loadPublications,
  type PublicationData,
} from '../../../../../features/content/publication-load.ts';
import { TeleprompterLink } from '../../../../../features/content/Teleprompter.tsx';
import { VideoFromScript } from '../../../../../features/content/VideoFromScript.tsx';
import type { Render, Template } from '../../../../../features/content/template-model.ts';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import type { Session } from '../../../../../lib/auth/store.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

async function items<T>(session: Session, path: string): Promise<T[]> {
  const response = await apiFetch(session, path);
  return response.ok ? ((await response.json()) as { items: T[] }).items : [];
}

/** Viewers may lack the asset library, brand templates or analytics; asking anyway would audit a
 * denied call per page view. */
async function loadParts(
  session: Session,
  draft: DraftDetail,
  permissions: Record<string, unknown>,
) {
  const id = draft.id;
  const [versions, comments, assets, renders, templates, guard, publications, metrics] =
    await Promise.all([
      items<VersionMeta>(session, `/drafts/${id}/versions`),
      items<DraftComment>(session, `/drafts/${id}/comments`),
      permissions['content.asset.view']
        ? items<Asset>(session, `/assets?kind=image&business_unit_id=${draft.business_unit_id}`)
        : [],
      items<Render>(session, `/drafts/${id}/renders`),
      permissions['content.brand.view']
        ? items<Template>(session, `/templates?brand_id=${draft.brand_id}`)
        : [],
      items<BrandguardCheck>(session, `/drafts/${id}/brandguard`),
      loadPublications(session, id, permissions),
      permissions['marketing.analytics.view']
        ? items<ContentTargetMetrics>(session, `/marketing/content-metrics?draft_id=${id}`)
        : null,
    ]);
  return { versions, comments, assets, renders, templates, guard, publications, metrics };
}

type Permissions = Record<string, string | undefined>;

function abilities(permissions: Permissions, draft: DraftDetail, userId?: string) {
  return {
    edit: canEditDraft(permissions['content.draft.edit'], draft, userId),
    comment: Boolean(permissions['content.draft.comment']),
    video: Boolean(permissions['content.asset.upload']),
    publish: Boolean(permissions['content.draft.publish']),
  };
}

/** A video script's teleprompter link and, for asset uploaders, its template video (T-557). */
function ScriptTools(props: { draft: DraftDetail; video: boolean; images: Asset[] }) {
  if (props.draft.format !== 'video_script') return null;
  return (
    <>
      <TeleprompterLink draftId={props.draft.id} />
      {props.video ? <VideoFromScript draftId={props.draft.id} images={props.images} /> : null}
    </>
  );
}

/** How the published targets did (T-604): only for analytics viewers (`metrics` is null else). */
function Performance(props: {
  metrics: ContentTargetMetrics[] | null;
  publications: PublicationData;
}) {
  if (!props.metrics) return null;
  const { publications, accounts } = props.publications;
  return <DraftMetrics items={props.metrics} publications={publications} accounts={accounts} />;
}

export default async function DraftPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const session = await requireSession(`/content/drafts/${id}`);
  const response = await apiFetch(session, `/drafts/${id}`);
  if (response.status === 403) return <Forbidden title="draft.title" />;
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`draft: ${response.status}`);
  const draft = (await response.json()) as DraftDetail;
  const me = await loadMe();
  const permissions = me?.permissions ?? {};
  const parts = await loadParts(session, draft, permissions);
  const { versions, comments, assets, renders, templates, guard, publications, metrics } = parts;
  const images = assets.filter((asset) => !asset.licence_expired);
  const can = abilities(permissions, draft, me?.id);
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold" dir="auto">
        {draft.title}
      </h1>
      <ScriptTools draft={draft} video={can.video} images={images} />
      <DraftBrandguard checks={guard} />
      <DraftView {...{ draft, versions, comments, images, can }} userId={me?.id} />
      <DraftRenders
        draftId={draft.id}
        templates={templates}
        renders={renders}
        canRender={can.edit}
      />
      <DraftPublications
        draftId={draft.id}
        data={publications}
        renders={renders}
        canPublish={can.publish}
      />
      <Performance metrics={metrics} publications={publications} />
    </main>
  );
}
