// Persian text for what the AI and knowledge APIs refuse (codes of T-302…T-309).
import { t, type MessageKey } from '@lavin/i18n';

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

export function problemText(problem: { status?: number; code: string }): string {
  const key = PROBLEMS[problem.code];
  if (key) return t(key);
  if (problem.status === 403) return t('common.forbidden');
  if (problem.status === 404) return t('common.notFound');
  return t('common.error');
}
