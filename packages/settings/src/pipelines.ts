// Sales pipelines (SALE-005, T-109) as one versioned, approved tenant setting. A deal pins the
// setting version it started on, so publishing a new version never changes the rules of open deals.
import { z } from 'zod';
import { localizedLabel } from './labels.ts';

export const PIPELINES_KEY = 'crm.pipelines';

const STAGE_ID = /^[a-z][a-z0-9_]{0,39}$/;
const stage = z.strictObject({
  id: z.string().regex(STAGE_ID),
  /** `{ fa, en? }` (T-352); a plain string from before still loads as Persian. */
  name: localizedLabel(100),
  probability: z.int().min(0).max(100),
  /** A terminal stage: the deal is won or lost there. Lost needs a reason. */
  outcome: z.enum(['won', 'lost']).optional(),
  /** Entering this stage needs a note (the mandatory activity of SALE-005). */
  requiresNote: z.boolean().optional(),
});

const pipeline = z
  .strictObject({
    key: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
    name: localizedLabel(100),
    stages: z.array(stage).min(2).max(20),
    /** Allowed moves: stage id → stage ids it may move to. Anything else is a refused jump. */
    transitions: z.record(z.string(), z.array(z.string()).max(20)),
  })
  .superRefine((value, context) => {
    const ids = new Set(value.stages.map((item) => item.id));
    const problem = (message: string) => context.addIssue({ code: 'custom', message });
    if (ids.size !== value.stages.length) problem('stage ids must be unique');
    if (value.stages[0]?.outcome) problem('the first stage cannot be terminal');
    for (const [from, targets] of Object.entries(value.transitions)) {
      if (!ids.has(from) || targets.some((target) => !ids.has(target)))
        problem(`transitions of ${from} name unknown stages`);
      if (value.stages.find((item) => item.id === from)?.outcome && targets.length)
        problem(`terminal stage ${from} cannot move`);
    }
  });

export const pipelinesSchema = z
  .strictObject({ pipelines: z.array(pipeline).min(1).max(20) })
  .refine(
    (value) => new Set(value.pipelines.map((item) => item.key)).size === value.pipelines.length,
    'pipeline keys must be unique',
  );

export type Pipelines = z.infer<typeof pipelinesSchema>;
export type Pipeline = Pipelines['pipelines'][number];
export type PipelineStage = Pipeline['stages'][number];
