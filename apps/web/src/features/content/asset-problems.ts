// Persian text for what the asset API refuses (T-314); file checks share the knowledge texts.
import { t, type MessageKey } from '@lavin/i18n';

const PROBLEMS: Record<string, MessageKey> = {
  FILE_TOO_LARGE: 'knowledge.problem.tooLarge',
  FILE_EMPTY: 'knowledge.problem.empty',
  FILE_TYPE_NOT_ALLOWED: 'knowledge.problem.type',
  FILE_INFECTED: 'knowledge.problem.infected',
  SCANNER_UNAVAILABLE: 'knowledge.problem.scanner',
  STORAGE_NOT_CONFIGURED: 'asset.problem.storage',
  UNKNOWN_BUSINESS_UNIT: 'brand.problem.unknownUnit',
  ASSET_KIND_MISMATCH: 'asset.problem.kind',
};

export function assetProblemText(problem: { status?: number; code: string }): string {
  const key = PROBLEMS[problem.code];
  if (key) return t(key);
  if (problem.status === 403) return t('common.forbidden');
  if (problem.status === 404) return t('common.notFound');
  return t('common.error');
}
