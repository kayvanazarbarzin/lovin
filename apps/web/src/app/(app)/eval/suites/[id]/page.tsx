// One EVAL suite (T-410): its versions and the cases of the chosen one, import of the next version
// (`eval.suite.edit`), the current rubric (`eval.rubric.manage` saves the next), and its runs with a
// start form (`eval.run.start`). The API decides every read and step; grants only hide forms.
import { notFound } from 'next/navigation';
import type { Case, Run, SuiteVersion, Suite } from '../../../../../features/eval/eval-model.ts';
import { ImportForm } from '../../../../../features/eval/ImportForm.tsx';
import { RubricPanel, type RubricVersion } from '../../../../../features/eval/RubricForm.tsx';
import { RunsPanel } from '../../../../../features/eval/RunsPanel.tsx';
import { SuiteVersions } from '../../../../../features/eval/SuiteVersions.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import type { Session } from '../../../../../lib/auth/store.ts';
import { UUID } from '../../../../../lib/api-call.ts';
import { getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
type Params = Promise<{ id: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;
type Detail = Suite & { versions: SuiteVersion[] };

async function read<T>(session: Session, path: string, fallback: T): Promise<T> {
  const response = await apiFetch(session, path);
  return response.ok ? ((await response.json()) as T) : fallback;
}

function chosenVersion(detail: Detail, requested: string | string[] | undefined) {
  const number = Number(requested);
  if (detail.versions.some((version) => version.number === number)) return number;
  return detail.current_version > 0 ? detail.current_version : null;
}

/** Cases of the chosen version, rubric versions (newest first) and runs the caller may see. */
async function loadParts(
  session: Session,
  input: { id: string; selected: number | null; canViewRuns: boolean },
) {
  const { id, selected } = input;
  const [cases, rubrics, runs] = await Promise.all([
    selected
      ? read(session, `/eval/suites/${id}/versions/${selected}`, { cases: [] as Case[] })
      : { cases: [] as Case[] },
    read(session, `/eval/suites/${id}/rubrics`, [] as RubricVersion[]),
    input.canViewRuns
      ? read(session, `/eval/runs?suite_id=${id}`, { items: [] as Run[] })
      : { items: [] as Run[] },
  ]);
  return { cases: cases.cases, rubric: rubrics[0] ?? null, runs: runs.items };
}

export default async function SuitePage(props: { params: Params; searchParams: SearchParams }) {
  const t = await getT();
  const { id } = await props.params;
  if (!UUID.test(id)) notFound();
  const session = await requireSession(`/eval/suites/${id}`);
  const [response, me] = await Promise.all([apiFetch(session, `/eval/suites/${id}`), loadMe()]);
  if (response.status === 403) return <Forbidden title="eval.title" />;
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`eval suite: ${response.status}`);
  const detail = (await response.json()) as Detail;
  const selected = chosenVersion(detail, (await props.searchParams)['version']);
  const permissions = me?.permissions ?? {};
  const canViewRuns = Boolean(permissions['eval.run.view']);
  const parts = await loadParts(session, { id, selected, canViewRuns });
  return (
    <main className="flex flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold" dir="auto">
        {detail.name}
      </h1>
      <a href="/eval" className="text-sm underline">
        {t('eval.back')}
      </a>
      <SuiteVersions
        suiteId={id}
        versions={detail.versions}
        selected={selected}
        cases={parts.cases}
      />
      {permissions['eval.suite.edit'] ? <ImportForm suite={detail} /> : null}
      <RubricPanel
        suiteId={id}
        current={parts.rubric}
        canManage={Boolean(permissions['eval.rubric.manage'])}
      />
      <RunsPanel suiteId={id} runs={parts.runs} canStart={Boolean(permissions['eval.run.start'])} />
    </main>
  );
}
