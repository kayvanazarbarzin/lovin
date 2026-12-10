// One verified step of a runbook drill (T-419): which runbook, what was checked, and what was seen
// (ids, counts, statuses — never a secret value).
export interface Check {
  runbook: string;
  name: string;
  ok: boolean;
  detail: string;
}

export const check = (runbook: string, name: string, ok: boolean, detail: string): Check => ({
  runbook,
  name,
  ok,
  detail,
});

/** What a drill step in the API container reports: its checks and the facts a later step needs. */
export interface StepResult {
  checks: Check[];
  data?: Record<string, unknown>;
}
