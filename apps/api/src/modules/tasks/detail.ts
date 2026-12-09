// GET /tasks/{id} (T-117): one card with its checklist, attachments, subtasks, dependencies and
// comments. Related cards are returned only while the caller can view them.
import { scopeFilter, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { attachment, ATTACHMENT_COLUMNS } from './attachment-schema.ts';
import { checklistItem, ITEM_COLUMNS } from './checklist.ts';
import { comment, COMMENT_COLUMNS } from './comments.ts';
import { cardOrDeny, type Card, type CardDeps } from './guard.ts';
import { userLocale } from '../orgs/index.ts';
import { SCOPE_COLUMNS, TASK_SELECT, taskIn, toTask, type TaskRow } from './repo.ts';
import { task, taskParams } from './schema.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const VIEW = 'tasks.task.view';

const dependency = z.object({ id: z.guid(), title: z.string().nullable(), done: z.boolean() });
const detail = task.extend({
  parent_id: z.guid().nullable(),
  checklist: z.array(checklistItem),
  attachments: z.array(attachment),
  subtasks: z.array(task),
  depends_on: z.array(dependency),
  comments: z.array(comment),
});

async function subtasks(deps: CardDeps, access: Access, parentId: string) {
  const scope = scopeFilter(access, VIEW, { columns: SCOPE_COLUMNS, firstParameter: 2 });
  const { rows } = await deps.pool.query<TaskRow>(
    `${TASK_SELECT} WHERE t.parent_id = $1 AND ${scope.text} ORDER BY t.created_at`,
    [parentId, ...scope.values],
  );
  return rows.map(toTask);
}

async function dependencies(deps: CardDeps, access: Access, taskId: string) {
  const scope = scopeFilter(access, VIEW, { columns: SCOPE_COLUMNS, firstParameter: 2 });
  const { rows } = await deps.pool.query<z.infer<typeof dependency>>(
    `SELECT t.id, t.title, c.is_terminal AS done
       FROM task.dependency d
       JOIN task.task t ON t.id = d.depends_on_id
       JOIN task.board_column c ON c.id = t.column_id
      WHERE d.task_id = $1 AND ${scope.text} ORDER BY t.created_at`,
    [taskId, ...scope.values],
  );
  return rows;
}

async function rowsOf(deps: CardDeps, sql: string, taskId: string) {
  return (await deps.pool.query(sql, [taskId])).rows;
}

export function detailRoute(app: App, deps: CardDeps) {
  const schema = { tags: ['tasks'], params: taskParams, response: { 200: detail } };
  app.get('/tasks/:id', { config: { permission: VIEW }, schema }, async (request, reply) => {
    const card = await cardOrDeny(
      deps,
      { request, reply },
      { id: request.params.id, permission: VIEW },
    );
    if (!card) return reply;
    const locale = await userLocale(deps.pool, card.access);
    return { ...taskIn(toTask(card.task), locale), ...(await extras(deps, card)) };
  });
}

async function extras(deps: CardDeps, card: Card) {
  const id = card.task.id;
  const scope = scopeFilter(card.access, VIEW, { columns: SCOPE_COLUMNS, firstParameter: 2 });
  const [parent, checklist, attachments, children, dependsOn, comments] = await Promise.all([
    deps.pool.query<{ id: string }>(
      `SELECT t.id FROM task.task t JOIN task.task child ON child.parent_id = t.id
        WHERE child.id = $1 AND ${scope.text}`,
      [id, ...scope.values],
    ),
    rowsOf(
      deps,
      `SELECT ${ITEM_COLUMNS} FROM task.checklist_item WHERE task_id = $1 ORDER BY position, created_at`,
      id,
    ),
    rowsOf(
      deps,
      `SELECT ${ATTACHMENT_COLUMNS} FROM task.attachment WHERE task_id = $1 ORDER BY created_at`,
      id,
    ),
    subtasks(deps, card.access, id),
    dependencies(deps, card.access, id),
    rowsOf(
      deps,
      `SELECT ${COMMENT_COLUMNS} FROM task.comment WHERE task_id = $1 ORDER BY created_at`,
      id,
    ),
  ]);
  return {
    parent_id: parent.rows[0]?.id ?? null,
    checklist,
    attachments,
    subtasks: children,
    depends_on: dependsOn,
    comments,
  };
}
