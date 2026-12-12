import { z } from 'zod';

const key = z
  .string()
  .max(120)
  .regex(/^[A-Z]+-[A-Z0-9-]+$/);
const kind = z.enum(['bpmn', 'dmn']);
const status = z.enum(['draft', 'validated', 'pending_approval', 'deployed', 'retired']);
export const idParams = z.object({ id: z.uuid() });
export const definition = z.object({
  id: z.uuid(),
  key,
  kind,
  version: z.int().positive(),
  status,
});
export const draftBody = z.strictObject({ key, kind, xml: z.string().min(1).max(2_000_000) });
export const sampleBody = z.strictObject({
  variables: z
    .record(
      z.string().regex(/^[a-z][A-Za-z0-9_]{0,79}$/),
      z.union([z.string().max(300), z.number(), z.boolean(), z.array(z.string().max(40)).max(50)]),
    )
    .refine((variables) => Object.keys(variables).length <= 50),
});
export const simulation = z.object({ path: z.array(z.string()) });
export type DraftInput = z.infer<typeof draftBody>;
export type Definition = z.infer<typeof definition>;
