// Shared frame of the two drilldown pages (T-330): title, the way back with the same filters, the
// table and a note when the API cut the list at its limit; `actions` holds the export (T-331).
import type { MessageKey } from '@lavin/i18n';
import type { ReactNode } from 'react';
import { getT } from '../../lib/locale.ts';

export interface DrilldownFrameProps {
  title: MessageKey;
  back: string;
  truncated: boolean;
  count: number;
  actions?: ReactNode;
  children: ReactNode;
}

export async function DrilldownFrame({
  title,
  back,
  truncated,
  count,
  actions,
  children,
}: DrilldownFrameProps) {
  const t = await getT();
  return (
    <main className="flex flex-col gap-4 p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{t(title)}</h1>
        <a href={back} className="text-sm text-brand-600 hover:underline">
          {t('analytics.back')}
        </a>
      </div>
      {actions}
      {truncated ? (
        <p role="status" className="text-sm text-muted">
          {t('analytics.truncated', { count })}
        </p>
      ) : null}
      {children}
    </main>
  );
}
