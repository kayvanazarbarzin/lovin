// Text for what the AI and knowledge APIs refuse (codes of T-302…T-309).
import type { MessageKey, Translate } from '@lavin/i18n';
import { problemKey, type Problem } from '../../lib/problems.ts';

const PROBLEMS: Record<string, MessageKey> = {
  AI_NOT_CONFIGURED: 'ai.problem.notConfigured',
  AI_PROMPT_NOT_ACTIVE: 'ai.problem.promptNotActive',
  AI_GATEWAY_FAILED: 'ai.problem.gateway',
  AI_REFUSED: 'ai.refused',
  AI_ACTION_REJECTED: 'ai.problem.actionRejected',
  AI_ACTION_DECIDED: 'ai.problem.actionDecided',
  AI_TOOL_FORBIDDEN: 'ai.problem.toolForbidden',
  AI_TOOL_NEEDS_USER: 'ai.problem.toolForbidden',
  AI_TOOL_CALL_INVALID: 'ai.problem.toolInvalid',
  AI_TOOL_NEEDS_CONTEXT: 'ai.problem.toolContext',
  SECOND_APPROVER_REQUIRED: 'ai.problem.secondApprover',
  PROMPT_STATE_CONFLICT: 'ai.problem.promptState',
  FILE_TOO_LARGE: 'knowledge.problem.tooLarge',
  FILE_EMPTY: 'knowledge.problem.empty',
  FILE_TYPE_NOT_ALLOWED: 'knowledge.problem.type',
  FILE_INFECTED: 'knowledge.problem.infected',
  SCANNER_UNAVAILABLE: 'knowledge.problem.scanner',
  STORAGE_NOT_CONFIGURED: 'knowledge.problem.storage',
  ACL_OUT_OF_SCOPE: 'knowledge.problem.acl',
  INVALID_ACL: 'knowledge.problem.acl',
  VALIDATION_FAILED: 'ai.problem.validation',
  AUTHZ_DENIED: 'common.forbidden',
  NOT_FOUND: 'common.notFound',
};

export const problemText = (problem: Problem, t: Translate) => t(problemKey(PROBLEMS, problem));
