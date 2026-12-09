// POST /tasks/bulk/transition (T-117): moves many cards to one column. Each card goes through the
// same RequestTransition as a single drag (own transaction, per-card scope, WIP, dependencies,
// engine). Cards that are not moved are skipped and reported; a card the caller may not move is
// reported as `not_found` (existence is not revealed) and audited as a denial.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { userLocale } from '../orgs/index.ts';
import type { CardDeps } from './guard.ts';
import { taskIn } from './repo.ts';
import { task } from './schema.ts';
import { transitionTask, type TransitionDeps, type TransitionOutcome } from './transition.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const ACTION = 'tasks.task.transition';

const body = z.strictObject({
  target_column_id: z.guid(),
  items: z
    .array(z.strictObject({ id: z.guid(), expected_version: z.int().nonnegative() }))
    .min(1)
    .max(100)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length, 'duplicate id'),
});
const result = z.object({
  moved: z.array(task),
  skipped: z.array(z.object({ id: z.guid(), reason: z.string() })),
});

function reasonOf(outcome: Exclude<TransitionOutcome, { kind: 'done' }>) {
  if (outcome.kind === 'not_found') return 'not_found';
  if (outcome.kind === 'precondition') return 'version_conflict';
  if (outcome.kind === 'invalid_form') return 'form_required';
  if (outcome.kind === 'forbidden') return 'not_permitted';
  return outcome.reason;
}

export function bulkRoute(app: App, options: CardDeps & TransitionDeps) {
  const schema = { tags: ['tasks'], body, response: { 200: result } };
  app.post(
    '/tasks/bulk/transition',
    { config: { permission: ACTION }, schema },
    async (request) => {
      const access = request.access;
      if (!access?.userId) throw new Error('permission guard did not run');
      const caller = { access, actorId: access.userId, correlationId: request.id };
      const locale = await userLocale(options.pool, access);
      const moved: z.infer<typeof task>[] = [];
      const skipped: { id: string; reason: string }[] = [];
      for (const item of request.body.items) {
        const outcome = await transitionTask(options, caller, {
          id: item.id,
          targetColumnId: request.body.target_column_id,
          expectedVersion: item.expected_version,
        });
        if (outcome.kind === 'done') {
          moved.push(taskIn(outcome.task, locale));
          continue;
        }
        skipped.push({ id: item.id, reason: reasonOf(outcome) });
        if (outcome.kind === 'not_found')
          await options.audit.write({
            tenant_id: access.tenantId,
            actor_type: 'user',
            actor_id: access.userId,
            action: ACTION,
            entity_type: 'tasks.task',
            entity_id: item.id,
            changes: { bulk: true },
            outcome: 'denied',
            correlation_id: request.id,
          });
      }
      return { moved, skipped };
    },
  );
}
