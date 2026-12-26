// What a settings server action reports back to the editor, and its message in the UI language.
import type { MessageKey, Translate } from '@lavin/i18n';
import { problemKey } from '../../lib/problems.ts';

export type ActionOutcome =
  | { ok: true; kind: 'active' | 'pending_approval' | 'test_passed' }
  | { ok: false; code: string; detail?: string };

const PROBLEMS: Record<string, MessageKey> = {
  VALIDATION_FAILED: 'settings.problem.validation',
  SETTING_TEST_FAILED: 'settings.problem.testFailed',
  SETTING_TEST_UNAVAILABLE: 'settings.problem.testUnavailable',
  VERSION_CONFLICT: 'settings.problem.conflict',
  SECOND_APPROVER_REQUIRED: 'settings.problem.secondApprover',
  VERSION_NOT_FOUND: 'settings.problem.versionNotFound',
  AUTHZ_DENIED: 'common.forbidden',
  SETTING_UNKNOWN: 'common.notFound',
};

const DONE: Record<'active' | 'pending_approval' | 'test_passed', MessageKey> = {
  active: 'settings.done.active',
  pending_approval: 'settings.done.pending',
  test_passed: 'settings.done.testPassed',
};

export function outcomeMessage(outcome: ActionOutcome, t: Translate): string {
  if (outcome.ok) return t(DONE[outcome.kind]);
  const key = problemKey(PROBLEMS, { code: outcome.code });
  // Test reasons and validation details are short codes/messages from the API, never secrets.
  return t(key, { detail: outcome.detail ?? '' });
}
