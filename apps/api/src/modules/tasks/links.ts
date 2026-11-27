// Task links to records of other modules (`related_type` / `related_id`). When records merge, their
// tasks follow the kept record; a merge rollback puts each task back on its original record.
import type { Queryable } from '@lavin/events';

export interface TaskLink {
  taskId: string;
  relatedId: string;
}

/** Points the tasks of `from` records at `to`; returns the original links for a rollback. */
export async function relinkTasks(
  tx: Queryable,
  move: { tenantId: string; relatedType: string; from: string[]; to: string },
): Promise<TaskLink[]> {
  const { rows } = await tx.query<{ id: string; related_id: string }>(
    `UPDATE task.task t SET related_id = $4, version = t.version + 1, updated_at = now()
       FROM (SELECT id, related_id FROM task.task
              WHERE tenant_id = $1 AND related_type = $2 AND related_id = ANY($3) FOR UPDATE) old
      WHERE t.id = old.id
      RETURNING t.id, old.related_id`,
    [move.tenantId, move.relatedType, move.from, move.to],
  );
  return rows.map((row) => ({ taskId: row.id, relatedId: row.related_id }));
}

/** Restores links returned by `relinkTasks`. */
export async function restoreTaskLinks(tx: Queryable, tenantId: string, links: TaskLink[]) {
  if (!links.length) return;
  await tx.query(
    `UPDATE task.task t SET related_id = l.related_id, version = t.version + 1, updated_at = now()
       FROM jsonb_to_recordset($2::jsonb) AS l("taskId" uuid, related_id text)
      WHERE t.tenant_id = $1 AND t.id = l."taskId"`,
    [
      tenantId,
      JSON.stringify(links.map((link) => ({ taskId: link.taskId, related_id: link.relatedId }))),
    ],
  );
}
