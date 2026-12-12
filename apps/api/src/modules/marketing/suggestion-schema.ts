// Response shape of an AI campaign suggestion (T-527).
import { z } from 'zod';
import { SUGGESTED_CHANNELS, type SuggestionRow } from './suggestions.ts';

const removed = z.object({ uncited_claim: z.number().int(), forbidden_word: z.number().int() });

export const suggestionView = z.object({
  id: z.guid(),
  campaign_id: z.guid(),
  brand_id: z.guid(),
  brief: z.string(),
  status: z.enum(['draft', 'accepted', 'rejected']),
  steps: z.array(
    z.object({
      channel: z.enum(SUGGESTED_CHANNELS),
      day: z.number().int(),
      segment_version_id: z.guid().nullable(),
      text: z.string(),
      flags: z.array(z.string()),
      removed,
    }),
  ),
  ai: z.object({
    prompt_key: z.string(),
    prompt_version: z.number().int().nullable(),
    model_version: z.string(),
    trace_id: z.guid(),
    brand_core_version_id: z.guid(),
    brand_core_version: z.number().int(),
    sources: z.array(z.record(z.string(), z.union([z.string(), z.number()]))),
    flags: z.array(z.string()),
    removed,
  }),
  created_by: z.guid(),
  created_at: z.iso.datetime(),
  decided_by: z.guid().nullable(),
  decided_at: z.iso.datetime().nullable(),
});

export const toSuggestionView = (row: SuggestionRow) => ({
  ...row,
  created_at: row.created_at.toISOString(),
  decided_at: row.decided_at?.toISOString() ?? null,
});
