// Supervisor monitor (T-521, PRD CTI-007; behind `feature.cti.monitor`): `GET /cti/calls/active`
// lists the live calls a supervisor may monitor and `POST /cti/calls/{id}/monitor` asks to listen,
// whisper or barge in from the supervisor's own extension. `cti.supervise.monitor` is checked on
// the call's agent: their team or unit must be in the grant (another team's call → audited 403).
// The API records the request, audits it and, per tenant policy, notifies the agent; the
// cti-gateway starts ChanSpy once (monitor.ts there).
import { scopeFilter, type Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import { readMonitorNotice } from '@lavin/settings';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export const MONITOR = 'cti.supervise.monitor';
export const MONITOR_FEATURE = 'feature.cti.monitor' as const;
export type MonitorMode = 'listen' | 'whisper' | 'barge';

export interface ActiveCall {
  id: string;
  connection_id: string;
  direction: string;
  extension: string;
  agent_user_id: string;
  agent_name: string;
  started_at: Date;
  answered_at: Date | null;
}

/** Live answered calls whose agent is in the caller's monitor scope (one call: `id`). */
export async function monitorableCalls(db: ClientBase, access: Access, id?: string) {
  const scope = scopeFilter(access, MONITOR, {
    columns: { tenant: 'c.tenant_id', team: 'tm.team_id', businessUnit: 'u.business_unit_id' },
    firstParameter: 2,
  });
  const { rows } = await db.query<ActiveCall>(
    `SELECT DISTINCT c.id, c.connection_id, c.direction, c.extension, c.agent_user_id,
            u.display_name AS agent_name, c.started_at, c.answered_at
       FROM call.call c
       JOIN orgs.user_profile u ON u.id = c.agent_user_id
       LEFT JOIN orgs.team_member tm ON tm.user_id = c.agent_user_id
      WHERE c.ended_at IS NULL AND c.extension IS NOT NULL
        AND ($1::uuid IS NULL OR c.id = $1) AND ${scope.text}
      ORDER BY c.started_at`,
    [id ?? null, ...scope.values],
  );
  return rows;
}

export interface MonitorActor {
  access: Access;
  userId: string;
  correlationId: string;
}

type Outcome =
  | { kind: 'missing' | 'other_team' | 'not_active' | 'no_extension' }
  | { kind: 'requested'; id: string };

async function callState(tx: ClientBase, tenantId: string, id: string) {
  const { rows } = await tx.query<{ ended: boolean; extension: string | null }>(
    `SELECT ended_at IS NOT NULL AS ended, extension FROM call.call
      WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
    [id, tenantId],
  );
  return rows[0];
}

async function supervisorExtension(tx: ClientBase, call: ActiveCall, userId: string) {
  const { rows } = await tx.query<{ extension: string }>(
    `SELECT extension FROM call.agent_extension WHERE connection_id = $1 AND user_id = $2
      ORDER BY extension LIMIT 1`,
    [call.connection_id, userId],
  );
  return rows[0]?.extension;
}

/** Records a monitor request for a live call in scope; refusals say why. */
export async function requestMonitor(
  tx: ClientBase,
  actor: MonitorActor,
  input: { callId: string; mode: MonitorMode },
): Promise<Outcome> {
  const state = await callState(tx, actor.access.tenantId, input.callId);
  if (!state) return { kind: 'missing' };
  if (state.ended || !state.extension) return { kind: 'not_active' };
  const [call] = await monitorableCalls(tx, actor.access, input.callId);
  if (!call) return { kind: 'other_team' };
  const extension = await supervisorExtension(tx, call, actor.userId);
  if (!extension) return { kind: 'no_extension' };
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO call.monitor_request (tenant_id, call_id, connection_id, supervisor_id,
       supervisor_extension, agent_extension, mode) VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      actor.access.tenantId,
      call.id,
      call.connection_id,
      actor.userId,
      extension,
      call.extension,
      input.mode,
    ],
  );
  const id = String(rows[0]?.id);
  await recordStart(tx, actor, { call, id, mode: input.mode });
  return { kind: 'requested', id };
}

/** Audit of every start; the agent's notice when the tenant's policy asks for it. */
async function recordStart(
  tx: ClientBase,
  actor: MonitorActor,
  input: { call: ActiveCall; id: string; mode: MonitorMode },
) {
  const tenantId = actor.access.tenantId;
  await writeAudit(tx, {
    tenant_id: tenantId,
    actor_type: 'user',
    actor_id: actor.userId,
    action: MONITOR,
    entity_type: 'cti.call',
    entity_id: input.call.id,
    changes: { mode: input.mode, request_id: input.id },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  if (!(await readMonitorNotice(tx, tenantId))) return;
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: tenantId,
      event_type: 'notification.requested.v1',
      schema_version: 1,
      aggregate_type: 'call_monitor',
      aggregate_id: input.id,
      aggregate_version: 1,
      correlation_id: actor.correlationId,
      actor: { type: 'user', id: actor.userId },
      payload: { to_users: [input.call.agent_user_id], template: 'call.monitored' },
    }),
  );
}
