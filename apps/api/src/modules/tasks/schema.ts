import { taskFormSchema } from '@lavin/settings';
import { z } from 'zod';

export const boardParams = z.object({ boardId: z.guid() });
export const taskParams = z.object({ id: z.guid() });

/** User-task form fields; `outcome` always comes from the target column, never from the client. */
const formData = z
  .record(
    z.string().regex(/^[a-zA-Z][\w]{0,40}$/),
    z.union([z.string().max(2000), z.number(), z.boolean()]),
  )
  .refine((data) => !Object.hasOwn(data, 'outcome'), 'outcome is set by the target column');

export const transitionBody = z.strictObject({
  target_column_id: z.guid(),
  expected_version: z.int().nonnegative(),
  position: z.number().optional(),
  form_data: formData.optional(),
});

export const task = z.object({
  id: z.guid(),
  kind: z.enum(['standalone', 'bpm']),
  title: z.string(),
  column_id: z.guid(),
  priority: z.int(),
  due_at: z.string().nullable(),
  sla_due_at: z.string().nullable(),
  assignee_id: z.guid().nullable(),
  team_id: z.guid().nullable(),
  related: z.object({ type: z.string(), id: z.string() }).optional(),
  /** The user-task form (JSON Schema subset) to fill before the card moves; absent = none. */
  form: taskFormSchema.optional(),
  /** Set when the engine ended the BPM task without a move on the board (T-562); the card is off the board. */
  ended_at: z.string().optional(),
  end_reason: z.enum(['completed', 'cancelled']).optional(),
  version: z.int(),
});

export const swimlane = z.enum(['team', 'campaign', 'account', 'assignee', 'none']);
export const boardQuery = z.object({ swimlane: swimlane.optional() });

export const boardList = z.array(z.object({ id: z.guid(), key: z.string(), name: z.string() }));

export const board = z.object({
  id: z.guid(),
  name: z.string(),
  /** How cards are grouped into rows; the board's default unless `?swimlane=` overrides it. */
  swimlane_by: swimlane,
  /** Team and assignee names of the visible cards (swimlane headings), by id. */
  lane_names: z.record(z.string(), z.string()),
  columns: z.array(
    z.object({
      id: z.guid(),
      name: z.string(),
      wip_limit: z.int().nullable(),
      /** BPM outcome a drop here completes the user task with; null = plain column. */
      outcome: z.string().nullable(),
      tasks: z.array(task),
    }),
  ),
});

export type Task = z.infer<typeof task>;
