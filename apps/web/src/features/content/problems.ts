// Text for what the Brand Core API refuses (codes of T-311/T-312/T-312b).
import type { MessageKey, Translate } from '@lavin/i18n';
import { problemKey, type Problem } from '../../lib/problems.ts';

const PROBLEMS: Record<string, MessageKey> = {
  SECOND_APPROVER_REQUIRED: 'brand.problem.secondApprover',
  CORE_VERSION_STATE: 'brand.problem.state',
  VALIDATION_FAILED: 'brand.problem.validation',
  BRAND_EXISTS: 'brand.problem.exists',
  VERSION_CONFLICT: 'brand.problem.versionConflict',
  UNKNOWN_BUSINESS_UNIT: 'brand.problem.unknownUnit',
};

export const problemText = (problem: Problem, t: Translate) => t(problemKey(PROBLEMS, problem));
