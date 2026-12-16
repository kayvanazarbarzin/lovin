// ERP write requests (T-553): the API's view, the problem codes of asking, approving and rejecting,
// and the worker's failure codes (`proforma_http_500`, `login_unreachable`, `feature_off` …) as
// text in the UI language.
import type { MessageKey, Translate } from '@lavin/i18n';
import type { DealLine } from '../crm/deal-lines-model.ts';

export const ERP_WRITE_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'sending',
  'sent',
  'failed',
] as const;
export type ErpWriteStatus = (typeof ERP_WRITE_STATUSES)[number];

export interface ErpWrite {
  id: string;
  deal_id: string;
  status: ErpWriteStatus;
  title: string;
  contact_name: string;
  currency: string | null;
  lines: DealLine[];
  net_total: number;
  vat_percent: number;
  vat: number;
  gross_total: number;
  requested_by: string | null;
  /** The caller asked for it, and so may not approve it. */
  mine: boolean;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
  reject_reason: string | null;
  sent_at: string | null;
  proforma_number: string | null;
  customer_created: boolean;
  failure: string | null;
}

export const isStatus = (value: unknown): value is ErpWriteStatus =>
  ERP_WRITE_STATUSES.some((status) => status === value);

/** A deal is sent once: no new request while one is open or was sent (a failed or rejected one
 * may be asked again). */
export const blocksNewRequest = (write: ErpWrite) =>
  write.status !== 'rejected' && write.status !== 'failed';

export const statusKey = (status: ErpWriteStatus): MessageKey => `erpWrite.status.${status}`;

export const WRITE_PROBLEMS: Readonly<Record<string, MessageKey>> = {
  DEAL_NOT_WON: 'erpWrite.problem.notWon',
  NO_LINES: 'erpWrite.problem.noLines',
  CONTACT_REQUIRED: 'erpWrite.problem.noContact',
  WRITE_OPEN: 'erpWrite.problem.open',
  SELF_APPROVAL: 'erpWrite.problem.selfApproval',
  WRITE_NOT_PENDING: 'erpWrite.problem.notPending',
  FEATURE_DISABLED: 'erpWrite.featureOff',
  VALIDATION_FAILED: 'erpWrite.problem.invalid',
};

const REASONS = new Set([
  'unreachable',
  'address_not_allowed',
  'template',
  'no_session',
  'unknown',
]);

function reasonText(code: string, t: Translate): string {
  const http = /^http_(\d{3})/.exec(code);
  if (http) return t('erpConnector.reason.http', { status: Number(http[1]) });
  if (code === 'no_id') return t('erpWrite.reason.noId');
  if (code === 'not_defined') return t('erpWrite.failure.notDefined');
  return t(`erpConnector.reason.${REASONS.has(code) ? code : 'unknown'}` as MessageKey);
}

/** Why the worker could not send a request, in words. */
export function failureText(code: string, t: Translate): string {
  if (code === 'feature_off') return t('erpWrite.failure.featureOff');
  if (code === 'write_not_defined') return t('erpWrite.failure.notDefined');
  const failed = /^(login|customer|proforma)_(.+)$/.exec(code);
  if (!failed) return t('erpWrite.failure.unknown');
  return t('erpWrite.failure.step', {
    step: t(`erpWrite.step.${failed[1] as 'login' | 'customer' | 'proforma'}`),
    reason: reasonText(failed[2] ?? 'unknown', t),
  });
}
