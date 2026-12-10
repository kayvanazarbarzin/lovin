// The prompt-version changes a release makes (T-407), as the process: the last stage (100 %)
// activates the candidate (the version active before is retired; approved_by = the release's AI
// owner, eval_run_id = its gated run); a rollback after that re-activates the version that was
// active before and marks the candidate rolled_back. Same rules as the registry (one active version
// per key, the key lock), with audit + `ai.prompt.changed.v1` in the release step's transaction.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import { PROCESS_ACTOR, type ReleaseRow } from './release-repo.ts';
import * as repo from './repo.ts';
import type { PromptDetail } from './schema.ts';

type PromptChange = {
  row: PromptDetail;
  previous: PromptDetail | undefined;
  action: string;
  release: ReleaseRow;
};

function changedEvent(input: PromptChange, correlationId: string) {
  const { row } = input;
  return createEvent({
    tenant_id: input.release.tenant_id,
    event_type: 'ai.prompt.changed.v1',
    schema_version: 1,
    aggregate_type: 'prompt',
    aggregate_id: row.id,
    aggregate_version: row.version,
    correlation_id: correlationId,
    actor: { type: 'service', id: PROCESS_ACTOR },
    payload: {
      key: row.key,
      version: row.version,
      status: row.status,
      previous_version: input.previous?.version ?? null,
    },
  });
}

async function record(tx: ClientBase, input: PromptChange) {
  const { row, release } = input;
  const correlationId = randomUUID();
  await writeAudit(tx, {
    tenant_id: release.tenant_id,
    actor_type: 'system',
    actor_id: PROCESS_ACTOR,
    action: `ai.prompt.${input.action}`,
    entity_type: 'prompt_version',
    entity_id: row.id,
    correlation_id: correlationId,
    outcome: 'success',
    changes: {
      version: row.version,
      status: row.status,
      release_id: release.id,
      ...(row.eval_run_id ? { eval_run_id: row.eval_run_id } : {}),
    },
  });
  await writeOutbox(tx, changedEvent(input, correlationId));
}

/** Candidate → active, the active one → retired. Refused (returns false) if the candidate moved. */
export async function activateCandidate(tx: ClientBase, release: ReleaseRow) {
  const tenantId = release.tenant_id;
  await repo.lockKey(tx, tenantId, release.prompt_key);
  const candidate = await repo.versionById(tx, tenantId, release.candidate_id);
  if (candidate?.status === 'active') return true;
  if (candidate?.status !== 'candidate' || !release.approved_by) return false;
  const previous = await repo.activeVersion(tx, tenantId, release.prompt_key);
  if (previous) await repo.setStatus(tx, { tenantId, id: previous.id, status: 'retired' });
  const active = await repo.setStatus(
    tx,
    { tenantId, id: candidate.id, status: 'active' },
    { approvedBy: release.approved_by, evalRunId: release.eval_run_id },
  );
  await record(tx, { row: active, previous, action: 'activate', release });
  return true;
}

/** After activation: the version active before → active again, the candidate → rolled_back. */
export async function restorePrevious(tx: ClientBase, release: ReleaseRow) {
  const tenantId = release.tenant_id;
  await repo.lockKey(tx, tenantId, release.prompt_key);
  const candidate = await repo.versionById(tx, tenantId, release.candidate_id);
  if (candidate?.status !== 'active') return;
  await repo.setStatus(tx, { tenantId, id: candidate.id, status: 'rolled_back' });
  if (!release.previous_id) return;
  const restored = await repo.setStatus(tx, {
    tenantId,
    id: release.previous_id,
    status: 'active',
  });
  await record(tx, { row: restored, previous: candidate, action: 'rollback', release });
}
