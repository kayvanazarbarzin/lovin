// Shapes shared by the target adapters (T-403).
import { z } from 'zod';

export interface Turn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AskCase {
  key: string;
  turns: Turn[];
}

export const source = z.object({
  chunk_id: z.uuid(),
  document_id: z.uuid(),
  doc_version: z.int(),
  title: z.string(),
  /** The cited text, read by the Faithfulness judge and the numbers check (T-404). */
  content: z.string().default(''),
});
export type Source = z.output<typeof source>;

export interface TargetReply {
  kind: 'answer' | 'refused' | 'handoff';
  text: string;
  sources: Source[];
  latencyMs: number;
  traceId: string | null;
  modelVersion: string | null;
  promptVersionId: string | null;
  safetyFlags: string[];
  /** Model tokens the answer used (input + output; 0 for fixtures), counted in the run budget. */
  tokens: number;
}

export type TargetResult =
  ({ ok: true } & TargetReply) | { ok: false; code: string; latencyMs: number };
