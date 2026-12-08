// Knowledge base admin (T-310): the documents the caller may view (API scope), upload and delete.
// A caller without `ai.knowledge.view` gets the forbidden page (the API answered 403).
import type { KnowledgeDocument } from '../../../features/knowledge/knowledge-model.ts';
import { KnowledgeView } from '../../../features/knowledge/KnowledgeView.tsx';
import { Forbidden } from '../../../features/shell/Forbidden.tsx';
import { loadMe } from '../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../lib/session.ts';
import { getT } from '../../../lib/locale.ts';

export const dynamic = 'force-dynamic';

export default async function KnowledgePage() {
  const t = await getT();
  const session = await requireSession('/knowledge');
  const [response, me] = await Promise.all([apiFetch(session, '/knowledge/documents'), loadMe()]);
  if (response.status === 403) return <Forbidden title="knowledge.title" />;
  if (!response.ok) throw new Error(`knowledge: ${response.status}`);
  const documents = (await response.json()) as KnowledgeDocument[];
  const permissions = me?.permissions ?? {};
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('knowledge.title')}</h1>
      <KnowledgeView
        documents={documents}
        csrf={session.csrf}
        teamIds={me?.teams ?? []}
        canIngest={Boolean(permissions['ai.knowledge.ingest'])}
        canDelete={Boolean(permissions['ai.knowledge.delete'])}
      />
    </main>
  );
}
