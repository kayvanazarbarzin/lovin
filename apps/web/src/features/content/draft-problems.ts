// Text for what the draft API refuses (T-315).
import type { MessageKey, Translate } from '@lavin/i18n';
import { problemKey, type Problem } from '../../lib/problems.ts';

const PROBLEMS: Record<string, MessageKey> = {
  VALIDATION_FAILED: 'draft.problem.invalid',
  VERSION_CONFLICT: 'draft.problem.stale',
  VERSION_NOT_FOUND: 'draft.problem.noVersion',
  ASSET_LICENCE_EXPIRED: 'draft.problem.licenceExpired',
  UNKNOWN_ASSET: 'draft.problem.unknownAsset',
  UNKNOWN_BRIEF: 'idea.problem.reference',
  UNKNOWN_MENTION: 'draft.problem.unknownMention',
};

export const draftProblemText = (problem: Problem, t: Translate) =>
  t(problemKey(PROBLEMS, problem));
