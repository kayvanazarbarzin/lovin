// EVAL golden sets (T-410): the suites the caller may view (`eval.suite.view`) and, when the API
// offers units for `eval.suite.edit`, a form for a new suite.
import type { Suite } from '../../../features/eval/eval-model.ts';
import { SuitesView, type SuitesViewProps } from '../../../features/eval/SuitesView.tsx';
import { Forbidden } from '../../../features/shell/Forbidden.tsx';
import { getT } from '../../../lib/locale.ts';
import { loadMe } from '../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function EvalPage() {
  const t = await getT();
  const session = await requireSession('/eval');
  const [list, me] = await Promise.all([apiFetch(session, '/eval/suites'), loadMe()]);
  if (list.status === 403) return <Forbidden title="eval.title" />;
  if (!list.ok) throw new Error(`eval suites: ${list.status}`);
  const suites = ((await list.json()) as { items: Suite[] }).items;
  const units = me?.permissions['eval.suite.edit'] ? await apiFetch(session, '/eval/units') : null;
  const offered = units?.ok
    ? ((await units.json()) as { items: SuitesViewProps['units'] }).items
    : [];
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('eval.title')}</h1>
      <SuitesView suites={suites} units={offered} />
    </main>
  );
}
