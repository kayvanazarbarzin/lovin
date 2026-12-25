// Text for what the marketing and broadcast APIs and the campaign cards refuse (T-326, T-614).
import type { MessageKey, Translate } from '@lavin/i18n';
import { problemKey } from '../../lib/problems.ts';

const PROBLEMS: Record<string, MessageKey> = {
  VALIDATION_FAILED: 'marketing.problem.invalid',
  INVALID_PERIOD: 'marketing.problem.period',
  VERSION_CONFLICT: 'marketing.problem.stale',
  CAMPAIGN_NOT_DRAFT: 'marketing.problem.notDraft',
  CAMPAIGN_LOCKED: 'marketing.problem.locked',
  REWORK_FIELD_LOCKED: 'marketing.problem.locked',
  UNKNOWN_BUSINESS_UNIT: 'marketing.problem.reference',
  UNKNOWN_TEAM: 'marketing.problem.reference',
  UNKNOWN_CHANNEL_ACCOUNT: 'marketing.problem.reference',
  UNKNOWN_CONTENT_DRAFT: 'marketing.problem.reference',
  UNKNOWN_SEGMENT_VERSION: 'marketing.problem.reference',
  UNKNOWN_LANDING_DRAFT: 'marketing.problem.reference',
  SEGMENT_CHANNEL_MISMATCH: 'marketing.problem.segmentChannel',
  FORM_INVALID: 'marketing.problem.reason',
  AD_ACCOUNT_EXISTS: 'ads.problem.accountExists',
  AD_SET_EXISTS: 'ads.problem.setExists',
  CURRENCY_MISMATCH: 'ads.problem.currency',
  UNKNOWN_TOUCHPOINT: 'marketing.problem.reference',
  INVALID_ROWS: 'ads.problem.rows',
  INVALID_DEFINITION: 'ads.problem.definition',
  UNKNOWN_EXPERIMENT_SUBJECT: 'marketing.problem.reference',
  EXPERIMENT_NOT_DRAFT: 'experiment.problem.notDraft',
  EXPERIMENT_RUNNING: 'experiment.problem.running',
  EXPERIMENT_NOT_RUNNING: 'experiment.problem.notRunning',
  ACCOUNT_NOT_USABLE: 'broadcast.problem.account',
  SUBJECT_REQUIRED: 'broadcast.missing.subject',
  CONTACT_NOT_FOUND: 'broadcast.problem.contact',
  SEGMENT_EMPTY: 'broadcast.problem.segmentEmpty',
  SEGMENT_TOO_LARGE: 'broadcast.problem.segmentLarge',
  SELF_APPROVAL: 'broadcast.problem.self',
  BROADCAST_NOT_DRAFT: 'broadcast.problem.notDraft',
};

/** Why the campaign rules refused a card move (`detail` of 409 TRANSITION_REJECTED). */
const REFUSALS: Record<string, MessageKey> = {
  approver_is_author: 'marketing.problem.ownApproval',
  campaign_closed: 'marketing.problem.closed',
};

export interface MarketingProblem {
  status?: number;
  code: string;
  detail?: string;
}

export function marketingProblemText(problem: MarketingProblem, t: Translate) {
  const refusal = problem.detail ? REFUSALS[problem.detail] : undefined;
  if (refusal) return t(refusal);
  if (problem.code === 'TRANSITION_REJECTED') return t('marketing.problem.rejected');
  return t(problemKey(PROBLEMS, problem));
}
