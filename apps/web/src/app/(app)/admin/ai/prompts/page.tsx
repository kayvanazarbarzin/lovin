// Prompt registry admin (T-310): `ai.prompt.view` to see versions; edit/publish steps follow the
// caller's grants (hints) and are decided by the API (a draft's author cannot activate it).
import type { PromptDetail, PromptVersion } from '../../../../../features/ai/prompt-model.ts';
import { PromptsView } from '../../../../../features/ai/PromptsView.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import type { Session } from '../../../../../lib/auth/store.ts';
import { UUID } from '../../../../../lib/api-call.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';
import { getT } from '../../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';
type SearchParams = Record<string, string | string[] | undefined>;

async function loadSelected(session: Session, id: string | string[] | undefined) {
  if (typeof id !== 'string' || !UUID.test(id)) return null;
  const response = await apiFetch(session, `/ai/prompts/${id}`);
  return response.ok ? ((await response.json()) as PromptDetail) : null;
}

export default async function PromptsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const t = await getT();
  const { id } = await searchParams;
  // A link to one version (e.g. sent to the second approver) survives the sign-in.
  const chosen = typeof id === 'string' && UUID.test(id) ? `?id=${id}` : '';
  const session = await requireSession(`/admin/ai/prompts${chosen}`);
  const [list, selected, me] = await Promise.all([
    apiFetch(session, '/ai/prompts'),
    loadSelected(session, id),
    loadMe(),
  ]);
  if (list.status === 403) return <Forbidden title="ai.prompt.title" />;
  if (!list.ok) throw new Error(`prompts: ${list.status}`);
  const permissions = me?.permissions ?? {};
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('ai.prompt.title')}</h1>
      <PromptsView
        versions={(await list.json()) as PromptVersion[]}
        selected={selected}
        canEdit={Boolean(permissions['ai.prompt.edit'])}
        canPublish={Boolean(permissions['ai.prompt.publish'])}
      />
    </main>
  );
}
