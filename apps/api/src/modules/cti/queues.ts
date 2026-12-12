// Skill-based queues (T-520, PRD CTI-007; behind `feature.cti.queues`): which PBX queue needs which
// skill, and each agent's skills with a level 1–5. A change marks the affected queues `pending`; the
// cti-gateway, the only process on the phone network, then sets the PBX queue members (penalty
// 5 − level) and writes back what it applied or the error. Every change is audited.
import type { Access } from '@lavin/authz';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export const QUEUES_FEATURE = 'feature.cti.queues' as const;

export interface QueueRow {
  id: string;
  connection_id: string;
  name: string;
  skill: string;
  sync_status: 'pending' | 'synced' | 'failed';
  error: string | null;
  members: { extension: string; penalty: number }[];
  synced_at: Date | null;
  waiting: number | null;
  observed: { name: string; status: string; paused: boolean }[] | null;
  observed_at: Date | null;
  version: number;
}

export interface Skill {
  skill: string;
  level: number;
}

export interface Actor {
  access: Access;
  actorId: string;
  correlationId: string;
}

const COLUMNS = `id, connection_id, name, skill, sync_status, error, members, synced_at, waiting,
  observed, observed_at, version`;

export async function listQueues(db: ClientBase, tenantId: string) {
  const { rows } = await db.query<QueueRow>(
    `SELECT ${COLUMNS} FROM call.queue WHERE tenant_id = $1 ORDER BY name, connection_id`,
    [tenantId],
  );
  return rows;
}

async function audit(
  tx: ClientBase,
  actor: Actor,
  entry: { type: 'cti.queue' | 'cti.agent_skill'; id: string; changes: Record<string, unknown> },
) {
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: 'cti.connection.configure',
    entity_type: entry.type,
    entity_id: entry.id,
    changes: entry.changes,
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
}

/** Creates or changes the skill a PBX queue needs; null when the connection is not the tenant's. */
export async function saveQueue(
  tx: ClientBase,
  actor: Actor,
  input: { connection_id: string; name: string; skill: string },
) {
  const { rows } = await tx.query<QueueRow>(
    `INSERT INTO call.queue (tenant_id, connection_id, name, skill)
     SELECT tenant_id, id, $3, $4 FROM call.pbx_connection WHERE tenant_id = $1 AND id = $2
     ON CONFLICT (connection_id, name) DO UPDATE
       SET skill = excluded.skill, sync_status = 'pending', error = NULL,
           version = call.queue.version + 1
     RETURNING ${COLUMNS}`,
    [actor.access.tenantId, input.connection_id, input.name, input.skill],
  );
  const queue = rows[0];
  if (queue) await audit(tx, actor, { type: 'cti.queue', id: queue.id, changes: { ...input } });
  return queue ?? null;
}

export async function agentSkills(db: ClientBase, tenantId: string, userId: string) {
  const { rows } = await db.query<Skill>(
    `SELECT skill, level FROM call.agent_skill WHERE tenant_id = $1 AND user_id = $2
      ORDER BY skill`,
    [tenantId, userId],
  );
  return rows;
}

/** A tenant member's skills, or null when the user is not in the tenant (404, like an unknown id). */
export async function memberSkills(db: ClientBase, tenantId: string, userId: string) {
  const { rowCount } = await db.query(
    'SELECT 1 FROM orgs.user_profile WHERE tenant_id = $1 AND id = $2',
    [tenantId, userId],
  );
  return rowCount === 1 ? agentSkills(db, tenantId, userId) : null;
}

/** Replaces an agent's skills; the queues of every skill gained, lost or re-levelled go pending. */
export async function replaceSkills(
  tx: ClientBase,
  actor: Actor,
  input: { userId: string; skills: Skill[] },
) {
  const tenantId = actor.access.tenantId;
  const { rowCount } = await tx.query(
    'SELECT 1 FROM orgs.user_profile WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
    [tenantId, input.userId],
  );
  if (rowCount !== 1) return null;
  const before = await agentSkills(tx, tenantId, input.userId);
  await tx.query('DELETE FROM call.agent_skill WHERE tenant_id = $1 AND user_id = $2', [
    tenantId,
    input.userId,
  ]);
  await tx.query(
    `INSERT INTO call.agent_skill (tenant_id, user_id, skill, level)
     SELECT $1, $2, s.skill, s.level FROM jsonb_to_recordset($3::jsonb) AS s(skill text, level int)`,
    [tenantId, input.userId, JSON.stringify(input.skills)],
  );
  const touched = [...new Set([...before, ...input.skills].map((item) => item.skill))];
  await tx.query(
    `UPDATE call.queue SET sync_status = 'pending', error = NULL
      WHERE tenant_id = $1 AND skill = ANY($2)`,
    [tenantId, touched],
  );
  await audit(tx, actor, {
    type: 'cti.agent_skill',
    id: input.userId,
    changes: { before, after: input.skills },
  });
  return input.skills;
}
