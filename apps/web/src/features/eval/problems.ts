// Text for what the EVAL API refuses (codes of T-402…T-409) and for an import's row errors.
import type { MessageKey, Translate } from '@lavin/i18n';
import { problemKey, type Problem } from '../../lib/problems.ts';

const PROBLEMS: Record<string, MessageKey> = {
  VALIDATION_FAILED: 'eval.problem.invalid',
  SUITE_KEY_TAKEN: 'eval.problem.keyTaken',
  UNKNOWN_BUSINESS_UNIT: 'eval.problem.unit',
  VERSION_CONFLICT: 'eval.problem.stale',
  INVALID_ROWS: 'eval.problem.rows',
  INVALID_CASES: 'eval.problem.rows',
  FILE_TOO_LARGE: 'eval.problem.fileTooLarge',
  INVALID_FILE: 'eval.problem.file',
  INVALID_RUBRIC: 'eval.problem.rubric',
  INVALID_TARGET: 'eval.problem.target',
  RUBRIC_REQUIRED: 'eval.problem.rubricRequired',
  UNKNOWN_SUITE_VERSION: 'eval.problem.noCases',
  STARTER_CANNOT_CHAT: 'eval.problem.cannotChat',
  INVALID_TRANSITION: 'eval.problem.transition',
  NOTHING_TO_RETRY: 'eval.problem.nothingToRetry',
  ITEM_NOT_FINISHED: 'eval.problem.itemNotFinished',
  JUDGE_NOT_IN_RUBRIC: 'eval.problem.judge',
  AI_NOT_CONFIGURED: 'ai.problem.notConfigured',
  PRINCIPAL_CANNOT_RETRIEVE: 'eval.problem.principal',
  AUTHZ_DENIED: 'common.forbidden',
  NOT_FOUND: 'common.notFound',
};

export const evalProblemText = (problem: Problem, t: Translate) => t(problemKey(PROBLEMS, problem));

const ROWS: Record<string, MessageKey> = {
  required: 'eval.row.required',
  too_long: 'eval.row.tooLong',
  unknown_column: 'eval.row.unknownColumn',
  missing_column: 'eval.row.missingColumn',
  invalid_csv: 'eval.row.invalidCsv',
  no_rows: 'eval.row.noRows',
  too_many_rows: 'eval.row.tooMany',
  duplicate_key: 'eval.row.duplicateKey',
};

/** One row problem's text; codes without their own text read as an invalid value. */
export const rowErrorText = (code: string, t: Translate) => t(ROWS[code] ?? 'eval.row.invalid');
