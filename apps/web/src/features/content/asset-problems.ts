// Text for what the asset, brief and idea APIs refuse (T-314, T-313); file checks share
// the knowledge texts.
import type { MessageKey, Translate } from '@lavin/i18n';
import { problemKey, type Problem } from '../../lib/problems.ts';

const PROBLEMS: Record<string, MessageKey> = {
  FILE_TOO_LARGE: 'knowledge.problem.tooLarge',
  FILE_EMPTY: 'knowledge.problem.empty',
  FILE_TYPE_NOT_ALLOWED: 'knowledge.problem.type',
  FILE_INFECTED: 'knowledge.problem.infected',
  SCANNER_UNAVAILABLE: 'knowledge.problem.scanner',
  STORAGE_NOT_CONFIGURED: 'asset.problem.storage',
  UNKNOWN_BUSINESS_UNIT: 'brand.problem.unknownUnit',
  ASSET_KIND_MISMATCH: 'asset.problem.kind',
  VALIDATION_FAILED: 'idea.problem.invalid',
  VERSION_CONFLICT: 'idea.problem.stale',
  IDEA_CONVERTED: 'idea.problem.converted',
  IDEA_NOT_NEW: 'idea.problem.converted',
  NO_CONTENT_BOARD: 'idea.problem.noBoard',
  UNKNOWN_BRIEF: 'idea.problem.reference',
  UNKNOWN_ASSET: 'idea.problem.reference',
  UNKNOWN_VOICE_ASSET: 'idea.problem.reference',
};

export const assetProblemText = (problem: Problem, t: Translate) =>
  t(problemKey(PROBLEMS, problem));
