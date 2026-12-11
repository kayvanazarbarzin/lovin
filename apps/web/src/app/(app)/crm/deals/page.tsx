// The deal kanban (T-541): pick a published pipeline (`?pipeline=`, else the first), then its board
// with the deals in the caller's scope. Moves need `crm.deal.transition`; the API checks each one.
import type { Translate } from '@lavin/i18n';
import { DealBoardView } from '../../../../features/crm/DealBoardView.tsx';
import { loadDealBoard, loadPipelines } from '../../../../features/crm/deal-load.ts';
import type { PipelineItem } from '../../../../features/crm/deal-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows } from '../../../../lib/navigation.ts';
import { requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

function PipelinePicker(props: { pipelines: PipelineItem[]; chosen: string; t: Translate }) {
  const { t } = props;
  return (
    <form method="get" className="flex flex-wrap items-end gap-3">
      <div className="flex flex-col gap-1">
        <label htmlFor="pipeline-picker" className="text-sm font-medium">
          {t('crm.deal.pipeline')}
        </label>
        <select
          id="pipeline-picker"
          name="pipeline"
          defaultValue={props.chosen}
          className="h-10 rounded-control border border-line bg-surface px-3 text-sm text-ink"
        >
          {props.pipelines.map((item) => (
            <option key={item.key} value={item.key}>
              {item.name}
            </option>
          ))}
        </select>
      </div>
      <button type="submit" className="rounded-control border border-line px-3 py-2 text-sm">
        {t('crm.deal.showBoard')}
      </button>
    </form>
  );
}

export default async function DealsPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [t, search] = await Promise.all([getT(), props.searchParams]);
  const session = await requireSession('/crm/deals');
  const [pipelines, me] = await Promise.all([loadPipelines(session), loadMe()]);
  if (!pipelines) return <Forbidden title="crm.deals.title" />;
  const asked = typeof search['pipeline'] === 'string' ? search['pipeline'] : '';
  const chosen = pipelines.find((item) => item.key === asked)?.key ?? pipelines[0]?.key ?? '';
  const board = chosen ? await loadDealBoard(session, chosen) : null;
  const permissions = me?.permissions ?? {};
  return (
    <main className="flex flex-col gap-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{board?.name ?? t('crm.deals.title')}</h1>
        {allows(permissions, 'crm.deal.create') && chosen ? (
          <a href={`/crm/deals/new?pipeline=${chosen}`} className="text-brand-700 underline">
            {t('crm.deals.new')}
          </a>
        ) : null}
      </header>
      {pipelines.length > 1 ? <PipelinePicker pipelines={pipelines} chosen={chosen} t={t} /> : null}
      {board ? (
        <DealBoardView
          key={board.id}
          initial={board}
          canMove={allows(permissions, 'crm.deal.transition')}
          {...(me ? { meId: me.id } : {})}
        />
      ) : (
        <p className="text-sm text-muted">{t('crm.deals.noPipeline')}</p>
      )}
    </main>
  );
}
