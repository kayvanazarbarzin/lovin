// The worker's knowledge gate loop (T-421): releases or rejects document versions waiting for their
// EVAL run and starts the next run (`runKnowledgeGate` in apps/api). It needs only the database; a
// run takes minutes, so it looks every half minute. A gate that cannot start its run fails the step
// (logged, backed off) until the setting or the suite is fixed.
import { runKnowledgeGate } from '@lavin/api';
import type { Running } from '@lavin/events';
import type pg from 'pg';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const GATE_IDLE_MS = 30_000;

export function knowledgeGate(
  resources: { lavin: pg.Pool; tenantId: string },
  health: Health,
): Running {
  const deps = { pool: resources.lavin, tenantId: resources.tenantId };
  return startLoop({
    step: () => runKnowledgeGate(deps),
    idleMs: GATE_IDLE_MS,
    report: health.reporter('knowledge-gate'),
  });
}
