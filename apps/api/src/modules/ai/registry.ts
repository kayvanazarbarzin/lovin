// Prompt registry lifecycle (ADR-004 §6): draft → candidate → active by a second user, rollback
// to a previously active version. One active version per key (unique index prompt_one_active).
// Activation also needs the EVAL gate (ADR-009 §5, T-406): a passing run for that exact version,
// stored as `eval_run_id` and named in the audit row. Rollback returns to a version that passed
// (or predates the gate) and is not gated again.
import { grantsOf, type Access } from '@lavin/authz';
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import * as repo from './repo.ts';
import type { DraftInput, DraftPatch, PromptDetail } from './schema.ts';

export interface Caller {
  access: Access;
  userId: string;
  correlationId: string;
}

export interface Target {
  id: string;
  permission: string;
}

/** The EVAL gate for one prompt version (injected: the eval module already depends on this one). */
export type ActivationGate = (
  db: Queryable,
  input: { tenantId: string; promptVersionId: string },
) => Promise<
  | { passed: true; runId: string }
  | { passed: false; code: 'EVAL_RUN_REQUIRED' | 'EVAL_GATE_FAILED' }
>;

export class PromptError extends Error {
  readonly status: 403 | 404 | 409;
  readonly code: string;

  constructor(status: PromptError['status'], code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function conflict(): never {
  throw new PromptError(409, 'PROMPT_STATE_CONFLICT');
}

function audit(tx: PoolClient, caller: Caller, row: PromptDetail, action: string) {
  return writeAudit(tx, {
    tenant_id: caller.access.tenantId,
    actor_id: caller.userId,
    actor_type: 'user',
    action: `ai.prompt.${action}`,
    entity_type: 'prompt_version',
    entity_id: row.id,
    correlation_id: caller.correlationId,
    outcome: 'success',
    changes: {
      key: row.key,
      version: row.version,
      status: row.status,
      ...(row.eval_run_id ? { eval_run_id: row.eval_run_id } : {}),
    },
  });
}

function changed(
  tx: PoolClient,
  caller: Caller,
  row: PromptDetail,
  previous: PromptDetail | undefined,
) {
  return writeOutbox(
    tx,
    createEvent({
      tenant_id: caller.access.tenantId,
      event_type: 'ai.prompt.changed.v1',
      schema_version: 1,
      aggregate_type: 'prompt',
      aggregate_id: row.id,
      aggregate_version: row.version,
      correlation_id: caller.correlationId,
      actor: { type: 'user', id: caller.userId },
      payload: {
        key: row.key,
        version: row.version,
        status: row.status,
        previous_version: previous?.version ?? null,
      },
    }),
  );
}

async function locked(tx: PoolClient, caller: Caller, target: Target) {
  const initial = await repo.findPrompt(tx, caller.access, target.id, target.permission);
  if (!initial) throw new PromptError(404, 'PROMPT_NOT_FOUND');
  await repo.lockKey(tx, caller.access.tenantId, initial.key);
  const row = await repo.findPrompt(tx, caller.access, target.id, target.permission);
  if (!row) throw new PromptError(404, 'PROMPT_NOT_FOUND');
  return row;
}

export function createDraft(pool: Pool, caller: Caller, input: DraftInput) {
  const { access } = caller;
  if (!grantsOf(access, 'ai.prompt.edit')?.some((grant) => grant.length === 0))
    throw new PromptError(403, 'AUTHZ_DENIED');
  return transaction(pool, async (tx) => {
    await repo.lockKey(tx, access.tenantId, input.key);
    const row = await repo.insertDraft(
      tx,
      { tenantId: access.tenantId, userId: caller.userId },
      input,
    );
    await audit(tx, caller, row, 'draft');
    return row;
  });
}

export function editDraft(pool: Pool, caller: Caller, target: Target, patch: DraftPatch) {
  return transaction(pool, async (tx) => {
    const row = await locked(tx, caller, target);
    if (row.status !== 'draft') conflict();
    const ids = { tenantId: caller.access.tenantId, id: row.id, userId: caller.userId };
    const updated = await repo.updateDraft(tx, ids, patch);
    await audit(tx, caller, updated, 'edit');
    return updated;
  });
}

export function removeDraft(pool: Pool, caller: Caller, target: Target) {
  return transaction(pool, async (tx) => {
    const row = await locked(tx, caller, target);
    if (row.status !== 'draft') conflict();
    await repo.deleteDraft(tx, caller.access.tenantId, row.id);
    await audit(tx, caller, row, 'delete');
    return row;
  });
}

export function submitDraft(pool: Pool, caller: Caller, target: Target) {
  return transaction(pool, async (tx) => {
    const row = await locked(tx, caller, target);
    if (row.status === 'candidate') return row;
    if (row.status !== 'draft') conflict();
    const ids = { tenantId: caller.access.tenantId, id: row.id };
    const candidate = await repo.setStatus(tx, { ...ids, status: 'candidate' });
    await audit(tx, caller, candidate, 'submit');
    return candidate;
  });
}

export function activate(pool: Pool, caller: Caller, target: Target, gate: ActivationGate) {
  return transaction(pool, async (tx) => {
    const row = await locked(tx, caller, target);
    if (row.status === 'active' && row.approved_by === caller.userId) return row;
    if (row.status !== 'candidate') conflict();
    if (row.created_by === caller.userId) throw new PromptError(409, 'SECOND_APPROVER_REQUIRED');
    const tenantId = caller.access.tenantId;
    const verdict = await gate(tx, { tenantId, promptVersionId: row.id });
    if (!verdict.passed) throw new PromptError(409, verdict.code);
    const previous = await repo.activeVersion(tx, tenantId, row.key);
    if (previous) await repo.setStatus(tx, { tenantId, id: previous.id, status: 'retired' });
    const active = await repo.setStatus(
      tx,
      { tenantId, id: row.id, status: 'active' },
      { approvedBy: caller.userId, evalRunId: verdict.runId },
    );
    await audit(tx, caller, active, 'activate');
    await changed(tx, caller, active, previous);
    return active;
  });
}

/** Re-activates an approved version that was active before; the current one becomes rolled_back. */
export function rollback(pool: Pool, caller: Caller, target: Target) {
  return transaction(pool, async (tx) => {
    const row = await locked(tx, caller, target);
    if (row.status === 'active') return row;
    const wasActive = row.status === 'retired' || row.status === 'rolled_back';
    if (!wasActive || !row.approved_by) conflict();
    const tenantId = caller.access.tenantId;
    const current = await repo.activeVersion(tx, tenantId, row.key);
    if (!current) conflict();
    await repo.setStatus(tx, { tenantId, id: current.id, status: 'rolled_back' });
    const active = await repo.setStatus(tx, { tenantId, id: row.id, status: 'active' });
    await audit(tx, caller, active, 'rollback');
    await changed(tx, caller, active, current);
    return active;
  });
}
