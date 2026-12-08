import { DecisionTableEditor } from '../../../../../features/bpm/DecisionTableEditor.tsx';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';
import { getT } from '../../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';

/** Permissions from /me are a UI hint only; saving and deploying are checked by the API. */
export default async function DecisionsPage() {
  const t = await getT();
  const session = await requireSession('/admin/bpm/decisions');
  const response = await apiFetch(session, '/me');
  const me = response.ok
    ? ((await response.json()) as { permissions: Record<string, string> })
    : null;
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('bpm.decisions.title')}</h1>
      {me?.permissions['bpm.definition.design'] ? (
        <DecisionTableEditor canSubmit={Boolean(me.permissions['bpm.definition.deploy'])} />
      ) : (
        <p role="alert" className="text-danger-600">
          {t('bpm.designer.forbidden')}
        </p>
      )}
    </main>
  );
}
