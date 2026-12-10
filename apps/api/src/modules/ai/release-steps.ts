// BPM-AI-CHANGE-01 service tasks (T-407), run by apps/worker's external worker as the process
// (actor `ai-release-process`), each in one transaction on the locked release with audit + event:
// - `ai.release.evaluate` waits (JobNotReady) until the golden-set run has finished, then applies
//   the regression gate (ADR-009 §5) → awaiting_approval, or rejected with the gate's reasons;
// - `ai.release.stage` serves the next share (the last stage, 100 %, activates the candidate) and
//   sets `monitorUntil`; a retried job (same job id) changes nothing;
// - `ai.release.check` reads the stage window's rates → next = rollback | monitor | stage | release;
// - `ai.release.rollback` returns to the version active before (re-activated after 100 %).
import { loadRunGate } from '@lavin/eval-service';
import { JobNotReady } from '@lavin/workflow-facade';
import type { ClientBase, Pool } from 'pg';
import { transaction } from '../../db.ts';
import { activateCandidate, restorePrevious } from './release-prompts.ts';
import {
  findRelease,
  recordRelease,
  RELEASE_CARD,
  updateRelease,
  type ReleaseRow,
} from './release-repo.ts';
import { stageMetrics } from './release-routing.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FINISHED_RUN = new Set(['completed', 'cancelled', 'budget_exceeded', 'failed']);
const SYSTEM = { type: 'system' } as const;

type Job = { id: string; variables: Record<string, unknown> };
type Step = (tx: ClientBase, release: ReleaseRow, job: Job) => Promise<Record<string, unknown>>;

function releaseIdOf(variables: Record<string, unknown>) {
  const id = variables['lavinRelatedId'];
  if (variables['lavinRelatedType'] !== RELEASE_CARD || typeof id !== 'string' || !UUID.test(id))
    throw new Error('process variables lavinRelatedType/lavinRelatedId do not name a release');
  return id;
}

const until = (release: ReleaseRow, from: Date) =>
  new Date(from.getTime() + release.monitor.window_seconds * 1000).toISOString();

const evaluate: Step = async (tx, release) => {
  if (release.status !== 'evaluating') return { eval_passed: release.status !== 'rejected' };
  const gate = await loadRunGate(tx, { runId: release.eval_run_id, tenantId: release.tenant_id });
  if (gate && !FINISHED_RUN.has(gate.run.status))
    throw new JobNotReady(`eval run ${gate.run.id} is ${gate.run.status}`);
  const passed = gate?.report.passed === true;
  const codes = gate ? gate.report.reasons.map((reason) => reason.code) : ['EVAL_RUN_MISSING'];
  const row = await updateRelease(tx, release.id, {
    status: passed ? 'awaiting_approval' : 'rejected',
    reason: passed ? null : `EVAL_GATE_FAILED: ${[...new Set(codes)].join(', ')}`,
  });
  await recordRelease(tx, SYSTEM, { row, action: 'ai.release.evaluate' });
  return { eval_passed: passed };
};

const stage: Step = async (tx, release, job) => {
  if (release.last_job_id === job.id) return { monitorUntil: until(release, release.updated_at) };
  if (release.status !== 'approved' && release.status !== 'staged')
    throw new Error(`release ${release.id} is ${release.status}, not stageable`);
  const next = release.stage + 1;
  const share = release.stages[next - 1];
  if (share === undefined) throw new Error(`release ${release.id} has no stage ${next}`);
  if (share === 100 && !(await activateCandidate(tx, release)))
    throw new Error(`release ${release.id}: the candidate is no longer a candidate`);
  // The database clock, as for the traces the window counts (the API host's clock may differ).
  const clock = await tx.query<{ now: Date }>('SELECT now() AS now');
  const row = await updateRelease(tx, release.id, {
    status: 'staged',
    stage: next,
    share,
    stage_started_at: clock.rows[0]?.now ?? new Date(),
    last_job_id: job.id,
  });
  await recordRelease(tx, SYSTEM, { row, action: 'ai.release.stage' });
  return { monitorUntil: until(row, row.updated_at) };
};

const check: Step = async (tx, release) => {
  if (release.status !== 'staged') return { next: 'rollback' };
  const metrics = await stageMetrics(tx, {
    tenantId: release.tenant_id,
    versionId: release.candidate_id,
    since: release.stage_started_at ?? release.updated_at,
    monitor: release.monitor,
  });
  const last = release.stage >= release.stages.length;
  const next = metrics.breach
    ? 'rollback'
    : !metrics.enough
      ? 'monitor'
      : last
        ? 'release'
        : 'stage';
  const reason = metrics.breach
    ? `${metrics.breach}: ${metrics.breach === 'flag_rate' ? metrics.flagged : metrics.refused}/${metrics.answers}`
    : release.reason;
  const row = await updateRelease(tx, release.id, {
    last_check: { ...metrics, checked_at: new Date().toISOString() },
    reason,
    ...(next === 'release' ? { status: 'released' as const } : {}),
  });
  const { answers, flagged, refused, breach } = metrics;
  const changes = { answers, flagged, refused, breach };
  await recordRelease(tx, SYSTEM, { row, action: 'ai.release.check', changes });
  return { next, ...(next === 'monitor' ? { monitorUntil: until(row, row.updated_at) } : {}) };
};

const rollback: Step = async (tx, release) => {
  if (release.status === 'rolled_back') return {};
  if (release.share === 100) await restorePrevious(tx, release);
  const row = await updateRelease(tx, release.id, { status: 'rolled_back', share: 0 });
  await recordRelease(tx, SYSTEM, { row, action: 'ai.release.rollback' });
  return {};
};

export function releaseStepHandlers(input: { db: Pool; tenantId: string }) {
  const handler = (step: Step) => (job: Job) =>
    transaction(input.db, async (tx) => {
      const id = releaseIdOf(job.variables);
      const release = await findRelease(tx, { tenantId: input.tenantId, id, lock: true });
      if (!release) throw new Error(`release ${id} not found`);
      return step(tx, release, job);
    });
  return {
    'ai.release.evaluate': handler(evaluate),
    'ai.release.stage': handler(stage),
    'ai.release.check': handler(check),
    'ai.release.rollback': handler(rollback),
  };
}
