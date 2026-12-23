'use client';
// Editorial kanban (T-323, MKT-004): the shown month's campaign and content items by stage. Read
// only: a stage changes on the content board (BPM-CONTENT-01) or the campaign, never here.
import type { MessageKey } from '@lavin/i18n';
import { useT } from '../shell/LocaleProvider.tsx';
import { ItemText } from './CalendarChip.tsx';
import { kanbanColumns, type CalendarData } from './calendar-model.ts';

export function EditorialKanban({ data }: { data: CalendarData }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted">{t('calendar.kanbanHint')}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-5" data-testid="kanban">
        {kanbanColumns(data).map((column) => (
          <section
            key={column.status}
            aria-labelledby={`stage-${column.status}`}
            className="rounded-control border border-line bg-surface p-2"
          >
            <h2 id={`stage-${column.status}`} className="mb-2 text-sm font-semibold">
              {t(`calendar.status.${column.status}` as MessageKey)}
            </h2>
            {column.items.length === 0 ? (
              <p className="text-xs text-muted">{t('calendar.emptyStage')}</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {column.items.map((item) => (
                  <li key={`${item.kind}:${item.id}`} className="rounded bg-subtle px-1 text-xs">
                    {item.draft_id ? (
                      <a href={`/content/drafts/${item.draft_id}`} className="block">
                        <ItemText item={item} />
                      </a>
                    ) : (
                      <ItemText item={item} />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
