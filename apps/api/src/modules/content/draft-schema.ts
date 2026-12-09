// Zod shapes of the draft API (T-315). Titles are Persian-normalized; block text keeps its digits
// (see draft-body.ts).
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';
import { BLOCK_TYPES, DIRECTIONS, draftBody, FORMATS } from './draft-body.ts';
import type { BlockDiff } from './draft-diff.ts';
import type { DraftRow, VersionMeta, VersionRow } from './drafts.ts';

export const draftCreate = z.strictObject({
  brand_id: z.guid(),
  brief_id: z.guid().nullable().default(null),
  format: z.enum(FORMATS),
  title: z.string().overwrite(normalizePersian).min(1).max(200),
  blocks: draftBody.shape.blocks.default([]),
});
export const draftQuery = z.object({
  brand_id: z.guid().optional(),
  format: z.enum(FORMATS).optional(),
});
export const draftParams = z.object({ id: z.guid() });
export const versionParams = z.object({ id: z.guid(), number: z.coerce.number().int().min(1) });
export const diffQuery = z.object({
  from: z.coerce.number().int().min(1),
  to: z.coerce.number().int().min(1),
});
export const ifMatch = z.object({ 'if-match': z.string().regex(/^(W\/)?"?\d{1,15}"?$/) });

const iso = z.iso.datetime();
const blockView = z.object({
  type: z.enum(BLOCK_TYPES),
  dir: z.enum(DIRECTIONS),
  text: z.string(),
  asset_id: z.guid().nullable(),
});
export const draftView = z.object({
  id: z.guid(),
  brand_id: z.guid(),
  business_unit_id: z.guid(),
  brief_id: z.guid().nullable(),
  campaign_id: z.guid().nullable(),
  idea_id: z.guid().nullable(),
  format: z.enum(FORMATS),
  title: z.string(),
  owner_id: z.guid(),
  current_version: z.number().int(),
  version: z.number().int(),
  created_at: iso,
  updated_at: iso,
});
const person = z.object({ id: z.guid(), display_name: z.string() });
export const draftDetail = draftView.extend({
  blocks: z.array(blockView),
  people: z.array(person),
});
/** Provenance of an AI-generated idea or version (T-318); null for a person's. */
export const aiMetaView = z.object({
  prompt_key: z.string(),
  prompt_version: z.number().int().nullable(),
  model_version: z.string(),
  trace_id: z.guid(),
  brand_core_version_id: z.guid(),
  brand_core_version: z.number().int(),
  sources: z.array(z.record(z.string(), z.union([z.string(), z.number()]))),
  flags: z.array(z.string()),
  removed: z.object({ uncited_claim: z.number().int(), forbidden_word: z.number().int() }),
});
export const versionMetaView = z.object({
  number: z.number().int(),
  restored_from: z.number().int().nullable(),
  created_by: z.guid(),
  created_at: iso,
  ai: aiMetaView.nullable(),
});
export const versionView = versionMetaView.extend({ blocks: z.array(blockView) });
const wordPart = z.object({ op: z.enum(['same', 'added', 'removed']), text: z.string() });
const blockDiff = z.union([
  z.object({ op: z.enum(['same', 'added', 'removed']), block: blockView }),
  z.object({
    op: z.literal('changed'),
    before: blockView,
    after: blockView,
    words: z.array(wordPart),
  }),
]);
export const diffView = z.object({
  from: z.number().int(),
  to: z.number().int(),
  blocks: z.array(blockDiff),
});

export const toDraftView = (row: DraftRow) => ({
  ...row,
  format: row.format as (typeof FORMATS)[number],
  version: Number(row.version),
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});
export const toVersionMeta = (row: VersionMeta) => ({
  number: row.number,
  restored_from: row.restored_from,
  created_by: row.created_by,
  created_at: row.created_at.toISOString(),
  ai: row.ai as z.infer<typeof aiMetaView> | null,
});
export const toVersionView = (row: VersionRow) => ({
  ...toVersionMeta(row),
  blocks: row.body.blocks,
});
export const toDiffView = (from: number, to: number, blocks: BlockDiff[]) => ({ from, to, blocks });
