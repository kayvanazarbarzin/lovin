// Persian text for what the Brand Core API refuses (codes of T-311/T-312/T-312b).
import { t, type MessageKey } from '@lavin/i18n';

const PROBLEMS: Record<string, MessageKey> = {
  SECOND_APPROVER_REQUIRED: 'brand.problem.secondApprover',
  CORE_VERSION_STATE: 'brand.problem.state',
  VALIDATION_FAILED: 'brand.problem.validation',
  BRAND_EXISTS: 'brand.problem.exists',
  VERSION_CONFLICT: 'brand.problem.versionConflict',
  UNKNOWN_BUSINESS_UNIT: 'brand.problem.unknownUnit',
};

export function problemText(problem: { status?: number; code: string }): string {
  const key = PROBLEMS[problem.code];
  if (key) return t(key);
  if (problem.status === 403) return t('common.forbidden');
  if (problem.status === 404) return t('common.notFound');
  return t('common.error');
}
