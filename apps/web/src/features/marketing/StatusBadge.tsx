'use client';
// A campaign's stage as text (T-326); colour is never the only signal.
import type { MessageKey } from '@lavin/i18n';
import { useT } from '../shell/LocaleProvider.tsx';

const KNOWN = new Set([
  'draft',
  'in_review',
  'in_approval',
  'changes_requested',
  'rejected',
  'scheduled',
  'running',
  'completed',
  'cancelled',
]);

export function StatusBadge({ status }: { status: string }) {
  const t = useT();
  const key = (
    KNOWN.has(status) ? `marketing.status.${status}` : 'marketing.status.other'
  ) as MessageKey;
  return (
    <span
      data-testid="campaign-status"
      data-status={status}
      className="rounded-full border border-line bg-subtle px-2 py-0.5 text-xs text-ink"
    >
      {t(key)}
    </span>
  );
}
