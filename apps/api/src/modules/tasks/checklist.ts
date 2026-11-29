// Card checklist (T-117): POST/PATCH/DELETE /tasks/{id}/checklist[/{itemId}] under tasks.task.edit.
// PATCH needs the item's version (412 when someone else changed it first).
import { normalizePersian } from '@lavin/i18n';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendProblem } from '../../problem.ts';
import { auditCardChange } from './card-audit.ts';
import { cardOrDeny, type Card, type CardDeps } from './guard.ts';
import { taskParams } from './schema.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const EDIT = 'tasks.task.edit';
const config = { permission: EDIT } as const;

export const checklistItem = z.object({
  id: z.guid(),
  title: z.string(),
  done: z.boolean(),
  position: z.int(),
  version: z.int(),
});
const itemParams = taskParams.extend({ itemId: z.guid() });
const title = z.string().overwrite(normalizePersian).min(1).max(200);
const createBody = z.strictObject({ title, position: z.int().min(0).optional() });
const updateBody = z.strictObject({
  title: title.optional(),
  done: z.boolean().optional(),
  expected_version: z.int().positive(),
});
export const ITEM_COLUMNS = 'id, title, done, position, version';

function changeItem(
  deps: CardDeps,
  card: Card,
  change: { action: string; correlationId: string },
  query: { text: string; values: unknown[] },
) {
  return transaction(deps.pool, async (tx) => {
    const { rows } = await tx.query<z.infer<typeof checklistItem>>(query);
    const item = rows[0];
    if (item) await auditCardChange(tx, card, { ...change, relatedId: item.id });
    return item;
  });
}

function createRoute(app: App, deps: CardDeps) {
  const schema = {
    tags: ['tasks'],
    params: taskParams,
    body: createBody,
    response: { 201: checklistItem },
  };
  app.post('/tasks/:id/checklist', { config, schema }, async (request, reply) => {
    const card = await cardOrDeny(
      deps,
      { request, reply },
      { id: request.params.id, permission: EDIT },
    );
    if (!card) return reply;
    const item = await changeItem(
      deps,
      card,
      { action: 'tasks.checklist.create', correlationId: request.id },
      {
        text: `INSERT INTO task.checklist_item (tenant_id, task_id, title, position)
       VALUES ($1, $2, $3, coalesce($4,
         (SELECT coalesce(max(position) + 1, 0) FROM task.checklist_item WHERE task_id = $2)))
       RETURNING ${ITEM_COLUMNS}`,
        values: [
          card.access.tenantId,
          card.task.id,
          request.body.title,
          request.body.position ?? null,
        ],
      },
    );
    if (!item) throw new Error('checklist insert returned no row');
    return reply.code(201).send(item);
  });
}

function updateRoute(app: App, deps: CardDeps) {
  const schema = {
    tags: ['tasks'],
    params: itemParams,
    body: updateBody,
    response: { 200: checklistItem },
  };
  app.patch('/tasks/:id/checklist/:itemId', { config, schema }, async (request, reply) => {
    const card = await cardOrDeny(
      deps,
      { request, reply },
      { id: request.params.id, permission: EDIT },
    );
    if (!card) return reply;
    const { title: newTitle, done, expected_version: version } = request.body;
    const item = await changeItem(
      deps,
      card,
      { action: 'tasks.checklist.update', correlationId: request.id },
      {
        text: `UPDATE task.checklist_item SET title = coalesce($3, title), done = coalesce($4, done),
              version = version + 1, updated_at = now()
        WHERE id = $1 AND task_id = $2 AND version = $5 RETURNING ${ITEM_COLUMNS}`,
        values: [request.params.itemId, card.task.id, newTitle ?? null, done ?? null, version],
      },
    );
    if (item) return item;
    const exists = await deps.pool.query(
      'SELECT 1 FROM task.checklist_item WHERE id = $1 AND task_id = $2',
      [request.params.itemId, card.task.id],
    );
    if (exists.rowCount)
      return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
    return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
  });
}

function deleteRoute(app: App, deps: CardDeps) {
  const schema = { tags: ['tasks'], params: itemParams, response: { 204: z.null() } };
  app.delete('/tasks/:id/checklist/:itemId', { config, schema }, async (request, reply) => {
    const card = await cardOrDeny(
      deps,
      { request, reply },
      { id: request.params.id, permission: EDIT },
    );
    if (!card) return reply;
    await changeItem(
      deps,
      card,
      { action: 'tasks.checklist.delete', correlationId: request.id },
      {
        text: `DELETE FROM task.checklist_item WHERE id = $1 AND task_id = $2 RETURNING ${ITEM_COLUMNS}`,
        values: [request.params.itemId, card.task.id],
      },
    );
    return reply.code(204).send(null);
  });
}

export function checklistRoutes(app: App, deps: CardDeps) {
  createRoute(app, deps);
  updateRoute(app, deps);
  deleteRoute(app, deps);
}
