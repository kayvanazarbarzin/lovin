// "Idea → task" (PRD CNT-003, T-313): a new idea becomes a card on the tenant's content board
// (key `content`), opened by and assigned to the caller in the idea's business unit, through the
// tasks module; the idea turns `converted` and keeps the card id. Same transaction throughout.
import type { ClientBase } from 'pg';
import { openSystemTask } from '../tasks/index.ts';
import type { Actor } from './assets.ts';
import { EDIT } from './content-record.ts';
import { findIdea, writeIdeaEdit, type IdeaRow } from './ideas.ts';

export const CONTENT_BOARD = 'content';
const TITLE_MAX = 300;

export type Conversion =
  | { kind: 'converted'; row: IdeaRow }
  | { kind: 'missing' }
  | { kind: 'not_new' }
  | { kind: 'no_board' };

/** First line of the idea, cut to the card title limit. */
export function cardTitle(body: string) {
  const line = body.split('\n')[0]?.trim() || body.trim();
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
}

export async function convertIdea(tx: ClientBase, actor: Actor, id: string): Promise<Conversion> {
  const idea = await findIdea(tx, actor.access, { id, permission: EDIT, lock: true });
  if (!idea) return { kind: 'missing' };
  if (idea.status !== 'new') return { kind: 'not_new' };
  const taskId = await openSystemTask(tx, {
    tenantId: actor.access.tenantId,
    boardKey: CONTENT_BOARD,
    title: cardTitle(idea.body),
    description: idea.link ? `${idea.body}\n\n${idea.link}` : idea.body,
    related: { type: 'content_idea', id: idea.id },
    actorId: actor.actorId,
    correlationId: actor.correlationId,
    user: { id: actor.actorId, businessUnitId: idea.business_unit_id },
  });
  if (!taskId) return { kind: 'no_board' };
  const edit = { fields: { status: 'converted', task_id: taskId } };
  const row = await writeIdeaEdit(tx, actor, { id: idea.id, edit });
  return { kind: 'converted', row };
}
