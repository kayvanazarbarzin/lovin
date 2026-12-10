// Knowledge gate decisions (T-421, ADR-009 §5, EVL-005). A version indexed while the gate is on
// waits as `pending_eval` with candidate chunks; one EVAL run covers every version that waited
// before it started (`gate_run_id`). Pass: the candidate chunks replace the live ones and the
// document is `indexed`. Fail: the candidates are removed, the document is `eval_failed` and the
// previous version keeps answering; the uploader and the AI owners are notified. Turning the gate
// off releases every waiting version. Each decision writes audit + `knowledge.document.gated.v1`.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

/** Directory group of the AI owners (`ai_admin`), as in the BPM AI-change process. */
export const AI_ADMINS_GROUP = 'lavin-ai-admins';
export type GateVerdict = 'eval_passed' | 'eval_failed' | 'gate_off';
export interface GateDecision {
  tenantId: string;
  /** null: every waiting version, whatever run covers it (the gate was turned off). */
  runId: string | null;
  passed: boolean;
  verdict: GateVerdict;
}
interface Decided {
  id: string;
  version: number;
  uploaded_by: string | null;
}
const ACTOR = 'knowledge-gate';

/** Waiting versions no run covers yet, locked so that two workers cannot both start a run. */
export async function awaitingGate(tx: ClientBase, tenantId: string) {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM know.document
      WHERE tenant_id = $1 AND status = 'pending_eval' AND gate_run_id IS NULL FOR UPDATE`,
    [tenantId],
  );
  return rows.map((row) => row.id);
}

/** Runs that still have waiting versions to decide. */
export async function openGateRuns(db: Pick<ClientBase, 'query'>, tenantId: string) {
  const { rows } = await db.query<{ gate_run_id: string }>(
    `SELECT DISTINCT gate_run_id FROM know.document
      WHERE tenant_id = $1 AND status = 'pending_eval' AND gate_run_id IS NOT NULL`,
    [tenantId],
  );
  return rows.map((row) => row.gate_run_id);
}

export async function assignGateRun(
  tx: ClientBase,
  input: { tenantId: string; runId: string; documentIds: string[] },
) {
  await tx.query(
    `UPDATE know.document SET gate_run_id = $2
      WHERE tenant_id = $1 AND id = ANY($3::uuid[]) AND status = 'pending_eval'`,
    [input.tenantId, input.runId, input.documentIds],
  );
}

async function promote(tx: ClientBase, ids: string[]) {
  await tx.query(
    'DELETE FROM know.chunk WHERE document_id = ANY($1::uuid[]) AND NOT pending_eval',
    [ids],
  );
  await tx.query('UPDATE know.chunk SET pending_eval = false WHERE document_id = ANY($1::uuid[])', [
    ids,
  ]);
  await tx.query(
    `UPDATE know.document SET status = 'indexed', failure_reason = NULL, updated_at = now()
      WHERE id = ANY($1::uuid[])`,
    [ids],
  );
}

async function reject(tx: ClientBase, ids: string[]) {
  await tx.query('DELETE FROM know.chunk WHERE document_id = ANY($1::uuid[]) AND pending_eval', [
    ids,
  ]);
  await tx.query(
    `UPDATE know.document SET status = 'eval_failed', failure_reason = 'eval_gate_failed',
            updated_at = now()
      WHERE id = ANY($1::uuid[])`,
    [ids],
  );
}

function event(
  input: GateDecision,
  document: Decided,
  body: { type: string; payload: Record<string, unknown> },
) {
  return createEvent({
    tenant_id: input.tenantId,
    event_type: body.type,
    schema_version: 1,
    aggregate_type: 'knowledge_document',
    aggregate_id: document.id,
    aggregate_version: document.version,
    correlation_id: input.runId ?? randomUUID(),
    actor: { type: 'system', id: ACTOR },
    payload: body.payload,
  });
}

async function recordDecision(tx: ClientBase, input: GateDecision, document: Decided) {
  const details = { version: document.version, run_id: input.runId, verdict: input.verdict };
  await writeAudit(tx, {
    tenant_id: input.tenantId,
    actor_type: 'system',
    actor_id: ACTOR,
    action: input.passed ? 'ai.knowledge.gate_passed' : 'ai.knowledge.gate_failed',
    entity_type: 'knowledge_document',
    entity_id: document.id,
    changes: details,
    outcome: 'success',
    correlation_id: input.runId ?? randomUUID(),
  });
  const payload = { document_id: document.id, passed: input.passed, ...details };
  await writeOutbox(tx, event(input, document, { type: 'knowledge.document.gated.v1', payload }));
}

async function notifyFailure(tx: ClientBase, input: GateDecision, document: Decided) {
  const audiences = [
    { to_group: AI_ADMINS_GROUP },
    ...(document.uploaded_by ? [{ to_users: [document.uploaded_by] }] : []),
  ];
  for (const audience of audiences) {
    const payload = { ...audience, template: 'knowledge.gate_failed', document_id: document.id };
    await writeOutbox(tx, event(input, document, { type: 'notification.requested.v1', payload }));
  }
}

/** Applies a verdict to the versions it covers; returns them (none: nothing was waiting). */
export async function decideGate(tx: ClientBase, input: GateDecision) {
  const { rows } = await tx.query<Decided>(
    `SELECT id, version, uploaded_by FROM know.document
      WHERE tenant_id = $1 AND status = 'pending_eval' AND ($2::uuid IS NULL OR gate_run_id = $2)
      ORDER BY id FOR UPDATE`,
    [input.tenantId, input.runId],
  );
  const ids = rows.map((row) => row.id);
  if (!ids.length) return rows;
  await (input.passed ? promote(tx, ids) : reject(tx, ids));
  for (const document of rows) {
    await recordDecision(tx, input, document);
    if (!input.passed) await notifyFailure(tx, input, document);
  }
  return rows;
}
