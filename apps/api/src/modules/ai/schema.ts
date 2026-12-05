import { z } from 'zod';

const key = z.string().regex(/^[a-z][a-z0-9_.-]{1,79}$/);
const status = z.enum(['draft', 'candidate', 'active', 'retired', 'rolled_back']);
// model_ref names the gateway purpose; the model itself comes from the ai.models setting.
const modelRef = z.enum(['chat', 'fast']);
const params = z.strictObject({
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.int().min(1).max(8192).optional(),
});
const body = z.string().min(1).max(50_000);

export const idParams = z.object({ id: z.uuid() });
export const listQuery = z.strictObject({ key: key.optional() });
export const promptVersion = z.object({
  id: z.uuid(),
  key,
  version: z.int().positive(),
  status,
  model_ref: modelRef,
  params,
  eval_run_id: z.uuid().nullable(),
  created_by: z.uuid(),
  approved_by: z.uuid().nullable(),
  created_at: z.date(),
});
export const promptDetail = promptVersion.extend({ body });
export const draftBody = z.strictObject({
  key,
  body,
  model_ref: modelRef,
  params: params.default({}),
});
export const draftPatch = z
  .strictObject({
    body: body.optional(),
    model_ref: modelRef.optional(),
    params: params.optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0);

export type PromptStatus = z.infer<typeof status>;
export type PromptDetail = z.infer<typeof promptDetail>;
export type DraftInput = z.infer<typeof draftBody>;
export type DraftPatch = z.infer<typeof draftPatch>;
