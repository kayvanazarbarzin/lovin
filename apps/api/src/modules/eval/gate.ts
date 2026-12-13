// Prompt activation gate (ADR-009 §5, PRD EVL-005, T-406), fail-closed. A prompt version may become
// active only when its newest completed run that answered with that exact version (`local_chat`,
// `channel_stub` or `call_analysis`; fixture answers prove nothing about a prompt) passes the gate against
// its suite's approved baseline. The ai module receives this check from server.ts, so neither module
// imports the other's internals (eval already uses the ai module's chat core).
import { loadRunGate } from '@lavin/eval-service';
import type { Queryable } from '@lavin/events';

export type PromptGateVerdict =
  | { passed: true; runId: string }
  | { passed: false; code: 'EVAL_RUN_REQUIRED' | 'EVAL_GATE_FAILED'; runId?: string };

export async function promptActivationGate(
  db: Queryable,
  input: { tenantId: string; promptVersionId: string },
): Promise<PromptGateVerdict> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM eval.run
      WHERE tenant_id = $1 AND target ? 'prompt_version_id' AND target->>'prompt_version_id' = $2
        AND target->>'adapter' IN ('local_chat', 'channel_stub', 'call_analysis') AND status = 'completed'
      ORDER BY finished_at DESC NULLS LAST, created_at DESC
      LIMIT 1`,
    [input.tenantId, input.promptVersionId],
  );
  const runId = rows[0]?.id;
  if (!runId) return { passed: false, code: 'EVAL_RUN_REQUIRED' };
  const gate = await loadRunGate(db, { runId, tenantId: input.tenantId });
  return gate?.report.passed
    ? { passed: true, runId }
    : { passed: false, code: 'EVAL_GATE_FAILED', runId };
}
