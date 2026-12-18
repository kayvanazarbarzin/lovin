// GET /tasks/{id} (T-117): one card with its checklist, attachments, subtasks, dependencies and
// comments. Related cards are returned only while the caller can view them. T-569: the card's board
// and the names of its people — everyone named on the card plus the active members of its team,
// who are the ones a comment can mention.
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
const person = z.object({ id: z.guid(), display_name: z.string() });
const detail = task.extend({
  board_id: z.guid(),
  parent_id: z.guid().nullable(),
  checklist: z.array(checklistItem),
  attachments: z.array(attachment),
  subtasks: z.array(task),
  depends_on: z.array(dependency),
  comments: z.array(comment),
  people: z.array(person),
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

async function people(deps: CardDeps, card: Card) {
  const { rows } = await deps.pool.query<z.infer<typeof person>>(
    `SELECT u.id, u.display_name FROM orgs.user_profile u
      WHERE u.tenant_id = $1
        AND (u.id = $3
          OR u.id IN (SELECT author_id FROM task.comment WHERE task_id = $2)
          OR u.id IN (SELECT unnest(mentions) FROM task.comment WHERE task_id = $2)
          OR u.id IN (SELECT uploaded_by FROM task.attachment WHERE task_id = $2)
          OR (u.status = 'active'
              AND u.id IN (SELECT user_id FROM orgs.team_member WHERE team_id = $4)))
      ORDER BY u.display_name, u.id`,
    [card.access.tenantId, card.task.id, card.task.assignee_id, card.task.team_id],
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
  const [parent, checklist, attachments, children, dependsOn, comments, named] = await Promise.all([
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
    people(deps, card),
  ]);
  return {
    board_id: card.task.board_id,
    parent_id: parent.rows[0]?.id ?? null,
    checklist,
    attachments,
    subtasks: children,
    depends_on: dependsOn,
    comments,
    people: named,
  };
}
