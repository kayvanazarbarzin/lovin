// Brandguard results of a draft (T-319, `GET /drafts/{id}/brandguard`): one check per version
// that went to review, newest first. Reason codes come from the server; a code without a message
// key is shown as is rather than hidden.
import { isMessageKey, type MessageKey } from '@lavin/i18n';

export type GuardStatus = 'pass' | 'warn' | 'fail';
export interface GuardReason {
  code: string;
  detail?: string;
}
export interface GuardCheck {
  key: string;
  status: GuardStatus;
  reasons: GuardReason[];
}
export interface BrandguardCheck {
  version_number: number;
  status: GuardStatus;
  checks: GuardCheck[];
  brand_core_version_id: string | null;
  rubric: { model_version?: string; prompt_version?: number | null } | null;
  checked_at: string;
}

/** The message key for `brandguard.<group>.<code>`, or null when there is none. */
export function guardKey(group: 'check' | 'reason', code: string): MessageKey | null {
  const key = `brandguard.${group}.${code}`;
  return isMessageKey(key) ? key : null;
}

/** Checks that need attention first (fail, then warn), passing ones last. */
export function byConcern(checks: GuardCheck[]): GuardCheck[] {
  const rank: Record<GuardStatus, number> = { fail: 0, warn: 1, pass: 2 };
  return [...checks].sort((a, b) => rank[a.status] - rank[b.status]);
}
