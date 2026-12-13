// Skill-based queues (T-520, PRD CTI-007; rows exist only behind `feature.cti.queues`). A pending
// `call.queue` row is claimed under `FOR UPDATE SKIP LOCKED`, so one gateway syncs it: every agent
// with the queue's skill and an extension on its connection becomes a dynamic member with penalty
// 5 − level (the PBX rings lower penalties first), members applied earlier who lost the skill are
// removed, and the row keeps what was applied — or the error, e.g. PBX_CAPABILITY_MISSING for a
// driver without queue member control. Each round also records the queues' observed status.
import type { Pool, PoolClient } from 'pg';
import { PbxCapabilityMissingError, type PbxDriver } from './driver.ts';
import { transaction } from './store.ts';

interface Member {
  extension: string;
  penalty: number;
}

interface QueueRow {
  id: string;
  tenant_id: string;
  connection_id: string;
  name: string;
  skill: string;
  members: Member[];
}

const CLAIM = `
  SELECT id, tenant_id, connection_id, name, skill, members FROM call.queue
   WHERE sync_status = 'pending' AND connection_id = ANY($1)
   ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`;

const WANTED = `
  SELECT e.extension, min(5 - s.level)::int AS penalty
    FROM call.agent_skill s
    JOIN call.agent_extension e ON e.tenant_id = s.tenant_id AND e.user_id = s.user_id
   WHERE s.tenant_id = $1 AND s.skill = $2 AND e.connection_id = $3
   GROUP BY e.extension ORDER BY e.extension`;

async function apply(driver: PbxDriver | undefined, queue: QueueRow, wanted: Member[]) {
  const control = driver?.queueMembers;
  if (!control) throw new PbxCapabilityMissingError('queue member');
  for (const member of wanted) await control.setMember({ queue: queue.name, ...member });
  const keep = new Set(wanted.map((member) => member.extension));
  for (const member of queue.members) {
    if (!keep.has(member.extension)) {
      await control.removeMember({ queue: queue.name, extension: member.extension });
    }
  }
}

const errorCode = (failure: unknown) =>
  failure instanceof PbxCapabilityMissingError
    ? failure.code
    : `PBX_ERROR: ${failure instanceof Error ? failure.message : 'failed'}`.slice(0, 500);

async function syncOne(tx: PoolClient, drivers: Map<string, PbxDriver>) {
  const { rows } = await tx.query<QueueRow>(CLAIM, [[...drivers.keys()]]);
  const queue = rows[0];
  if (!queue) return false;
  const { rows: wanted } = await tx.query<Member>(WANTED, [
    queue.tenant_id,
    queue.skill,
    queue.connection_id,
  ]);
  const error = await apply(drivers.get(queue.connection_id), queue, wanted).then(
    () => null,
    errorCode,
  );
  await tx.query(
    error === null
      ? `UPDATE call.queue SET sync_status = 'synced', error = NULL, members = $2, synced_at = now()
          WHERE id = $1`
      : "UPDATE call.queue SET sync_status = 'failed', error = $2 WHERE id = $1",
    [queue.id, error ?? JSON.stringify(wanted)],
  );
  return true;
}

/** Syncs every pending queue of the connections that have a running driver. */
export async function syncQueues(pool: Pool, drivers: Map<string, PbxDriver>) {
  while (await transaction(pool, (tx) => syncOne(tx, drivers)));
}

async function observeOne(
  pool: Pool,
  driver: PbxDriver,
  row: { connection_id: string; names: string[] },
) {
  const status = await driver.getQueueStatus();
  for (const queue of status.filter((item) => row.names.includes(item.queue))) {
    await pool.query(
      `UPDATE call.queue SET waiting = $3, observed = $4, observed_at = now()
        WHERE connection_id = $1 AND name = $2`,
      [row.connection_id, queue.queue, queue.waiting, JSON.stringify(queue.members)],
    );
  }
}

/** Records the PBX's view (waiting callers, members) of each configured queue. One connection's
 * failure does not hold up the others; a driver without queue status (a plugin that does not
 * declare it) is skipped quietly, and the first other failure is thrown at the end. */
export async function observeQueues(pool: Pool, drivers: Map<string, PbxDriver>) {
  const { rows } = await pool.query<{ connection_id: string; names: string[] }>(
    `SELECT connection_id, array_agg(name) AS names FROM call.queue
      WHERE connection_id = ANY($1) GROUP BY connection_id`,
    [[...drivers.keys()]],
  );
  const errors: unknown[] = [];
  for (const row of rows) {
    await observeOne(pool, drivers.get(row.connection_id) as PbxDriver, row).catch((error) => {
      if (!(error instanceof PbxCapabilityMissingError)) errors.push(error);
    });
  }
  if (errors.length > 0) throw errors[0];
}
