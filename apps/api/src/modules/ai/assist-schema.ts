import { z } from 'zod';

export const turn = z.strictObject({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(8_000),
});
export const replyBody = z.strictObject({
  question: z.string().trim().min(1).max(4_000),
  /** Earlier turns of the same chat, oldest first (the channel or page keeps them). */
  history: z.array(turn).max(20).default([]),
});
export type ReplyBody = z.infer<typeof replyBody>;

const citation = z.object({
  chunk_id: z.uuid(),
  document_id: z.uuid(),
  doc_version: z.int().positive(),
  title: z.string(),
});
export const replyResult = z.object({
  answer: z.string(),
  /** false: nothing the caller may read answers the question; `answer` is the fixed refusal. */
  grounded: z.boolean(),
  citations: z.array(citation),
  trace_id: z.uuid(),
  model_version: z.string().optional(),
});

const subject = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('conversation'), id: z.uuid() }),
  z.strictObject({ type: z.literal('case'), id: z.uuid() }),
  /** Timeline 360 of a CRM contact (Lavin contact id). */
  z.strictObject({ type: z.literal('timeline'), id: z.uuid() }),
]);
export type Subject = z.infer<typeof subject>;
export const subjectBody = z.strictObject({ subject });
export const recordResult = z.object({
  text: z.string(),
  trace_id: z.uuid(),
  model_version: z.string(),
});
