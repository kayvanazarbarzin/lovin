// One EVAL run (T-410): `eval.run.view`. While the run is worked the page only re-reads the run and
// its gate; diagnostics (retrieval per item) and agreement are read once it has stopped.
import { notFound } from 'next/navigation';
import {
  isActive,
  runSteps,
  type Agreement,
  type Diagnostics,
  type Run,
  type RunReport,
} from '../../../../../features/eval/eval-model.ts';
import type { DiagnosticsResult } from '../../../../../features/eval/RunInsights.tsx';
import { RunView } from '../../../../../features/eval/RunView.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import type { Session } from '../../../../../lib/auth/store.ts';
import { UUID } from '../../../../../lib/api-call.ts';
import { getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

async function readJson<T>(session: Session, path: string): Promise<T | null> {
  const response = await apiFetch(session, path);
  return response.ok ? ((await response.json()) as T) : null;
}

async function readDiagnostics(session: Session, id: string): Promise<DiagnosticsResult> {
  const response = await apiFetch(session, `/eval/runs/${id}/diagnostics`);
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.ok) return { ok: true, value: body as unknown as Diagnostics };
  const code = typeof body['code'] === 'string' ? body['code'] : 'ERROR';
  return { ok: false, status: response.status, code };
}

const stillRunning = { ok: false, status: 409, code: 'RUN_ACTIVE' } as const;

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const t = await getT();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const session = await requireSession(`/eval/runs/${id}`);
  const [response, me] = await Promise.all([apiFetch(session, `/eval/runs/${id}`), loadMe()]);
  if (response.status === 403) return <Forbidden title="eval.title" />;
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`eval run: ${response.status}`);
  const run = (await response.json()) as Run;
  const active = isActive(run.status);
  const [report, diagnostics, agreement] = await Promise.all([
    readJson<RunReport>(session, `/eval/runs/${id}/report`),
    active ? stillRunning : readDiagnostics(session, id),
    active ? null : readJson<Agreement>(session, `/eval/runs/${id}/agreement`),
  ]);
  const permissions = me?.permissions ?? {};
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('eval.run.titleOne')}</h1>
      <a href={`/eval/suites/${run.suite_id}`} className="text-sm underline">
        {t('eval.run.backToSuite')}
      </a>
      <RunView
        run={run}
        report={report}
        diagnostics={diagnostics}
        agreement={agreement}
        steps={runSteps(run.status, permissions)}
        canLabel={Boolean(permissions['eval.suite.edit'])}
      />
    </main>
  );
}
