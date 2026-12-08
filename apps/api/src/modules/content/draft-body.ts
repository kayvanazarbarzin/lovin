// Draft body (T-315): ordered blocks, each with its own text direction (auto/rtl/ltr); image blocks
// point at a library asset of the draft's business unit. Letters are Persian-normalized (ی/ک),
// but digits stay as written: a draft is copy to publish, and "۵ نکته" must not become "5 نکته".
import type { Queryable } from '@lavin/events';
import { z } from 'zod';
import { assetUse } from './assets.ts';

export const FORMATS = [
  'article',
  'landing',
  'email',
  'caption',
  'cta',
  'headline',
  'video_script',
  'call_script',
  'objection_reply',
  'ad_copy',
] as const;
export const BLOCK_TYPES = ['heading', 'paragraph', 'list', 'quote', 'cta', 'image'] as const;
export const DIRECTIONS = ['auto', 'rtl', 'ltr'] as const;

const letters = (text: string) => text.normalize('NFC').replace(/[يى]/gu, 'ی').replace(/ك/gu, 'ک');

export const block = z
  .strictObject({
    type: z.enum(BLOCK_TYPES),
    dir: z.enum(DIRECTIONS).default('auto'),
    text: z.string().max(20_000).transform(letters),
    asset_id: z.guid().nullable().default(null),
  })
  .refine((value) => (value.type === 'image') === (value.asset_id !== null), {
    message: 'image blocks, and only they, carry asset_id',
    path: ['asset_id'],
  });
export const draftBody = z.strictObject({ blocks: z.array(block).max(200) });

export type DraftBody = z.infer<typeof draftBody>;
export type Block = DraftBody['blocks'][number];

/**
 * Null when every image asset of `body` may go into a new version at `at`, else the problem:
 * an asset outside the unit or deleted is unknown (422), an expired licence is a conflict (409).
 */
export async function checkBodyAssets(
  db: Queryable,
  input: { tenantId: string; businessUnitId: string; body: DraftBody; at: Date },
): Promise<{ status: 409 | 422; code: string } | null> {
  const ids = new Set(input.body.blocks.flatMap((item) => (item.asset_id ? [item.asset_id] : [])));
  for (const assetId of ids) {
    const { tenantId, businessUnitId, at } = input;
    const use = await assetUse(db, { tenantId, businessUnitId, assetId, at });
    if (use === 'missing') return { status: 422, code: 'UNKNOWN_ASSET' };
    if (use === 'licence_expired') return { status: 409, code: 'ASSET_LICENCE_EXPIRED' };
  }
  return null;
}
