// The accounts-to-fix page (T-583): what GET /accounts/problems returns and how a problem reads.
// Pure, so it is unit-tested.
import type { MessageKey } from '@lavin/i18n';

export const PROBLEM_LABELS = {
  UNKNOWN_CUSTOMER_TYPE: 'crm.problem.customerType',
  UNKNOWN_TIER: 'crm.problem.tier',
  INVALID_PROVINCE: 'crm.problem.province',
  INVALID_POSTAL_CODE: 'crm.problem.postalCode',
} as const satisfies Record<string, MessageKey>;
export type ProblemCode = keyof typeof PROBLEM_LABELS;

export interface AccountProblem {
  account_id: string;
  name?: string;
  problems: ProblemCode[];
}

/** Label keys of an account's problems; a code this page does not know is left out. */
export function problemLabels(codes: readonly string[]): MessageKey[] {
  return codes.flatMap((code) =>
    Object.hasOwn(PROBLEM_LABELS, code) ? [PROBLEM_LABELS[code as ProblemCode]] : [],
  );
}

/** The page itself, one page further. */
export function nextProblemsHref(cursor: string | null): string | null {
  if (!cursor) return null;
  return `/crm/accounts/problems?${new URLSearchParams({ cursor }).toString()}`;
}
