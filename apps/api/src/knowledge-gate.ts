// The knowledge gate job (T-421, ADR-009 §5), run by apps/worker. It joins the knowledge module
// (waiting versions, verdicts) and the eval module (the gate run), so it lives outside both: eval
// already reads knowledge, and knowledge must not import eval. Each step: with the gate off, every
// waiting version is released; otherwise a finished run decides the versions it covers (pass only
// when the run completed and its regression gate passed — fail-closed, like prompt activation),
// and, when no run is open, one run of the gate suite starts for every version waiting (debounce).
import { loadRunGate } from '@lavin/eval-service';
import { readKnowledgeGate } from '@lavin/settings';
import type { Pool } from 'pg';
import { transaction } from './db.ts';
import { startKnowledgeGateRun } from './modules/eval/index.ts';
import {
  assignGateRun,
  awaitingGate,
  decideGate,
  openGateRuns,
} from './modules/knowledge/index.ts';

export interface KnowledgeGateDeps {
  pool: Pool;
  tenantId: string;
}
const OPEN_RUN = new Set(['queued', 'running', 'paused']);

/** The gate is configured but cannot start its run (unknown suite, owner may not chat …). */
export class KnowledgeGateError extends Error {}

async function settle(deps: KnowledgeGateDeps, runId: string) {
  const gate = await loadRunGate(deps.pool, { runId, tenantId: deps.tenantId });
  if (gate && OPEN_RUN.has(gate.run.status)) return;
  const passed = gate?.run.status === 'completed' && gate.report.passed;
  await transaction(deps.pool, (tx) =>
    decideGate(tx, {
      tenantId: deps.tenantId,
      runId,
      passed,
      verdict: passed ? 'eval_passed' : 'eval_failed',
    }),
  );
}

async function startIfWaiting(deps: KnowledgeGateDeps, suiteKey: string) {
  await transaction(deps.pool, async (tx) => {
    if ((await openGateRuns(tx, deps.tenantId)).length) return;
    const waiting = await awaitingGate(tx, deps.tenantId);
    if (!waiting.length) return;
    const started = await startKnowledgeGateRun(tx, { tenantId: deps.tenantId, suiteKey });
    if ('code' in started)
      throw new KnowledgeGateError(`knowledge gate run not started: ${started.code}`);
    const runId = started.run.id;
    await assignGateRun(tx, { tenantId: deps.tenantId, runId, documentIds: waiting });
  });
}

/** One step of the worker loop; never reports more work (runs take minutes, not milliseconds). */
export async function runKnowledgeGate(deps: KnowledgeGateDeps): Promise<boolean> {
  const gate = await readKnowledgeGate(deps.pool, deps.tenantId);
  if (!gate.enabled || !gate.suite_key) {
    const release = {
      tenantId: deps.tenantId,
      runId: null,
      passed: true,
      verdict: 'gate_off' as const,
    };
    await transaction(deps.pool, (tx) => decideGate(tx, release));
    return false;
  }
  for (const runId of await openGateRuns(deps.pool, deps.tenantId)) await settle(deps, runId);
  await startIfWaiting(deps, gate.suite_key);
  return false;
}
