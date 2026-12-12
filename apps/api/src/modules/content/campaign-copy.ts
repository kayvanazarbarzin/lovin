// Content side of an AI campaign suggestion (T-527, AI-009): the brand whose approved Brand Core
// grounds the copy must be in the caller's draft-create scope; accepting the suggestion stores each
// step's copy as a new draft of that brand for the campaign, its only version marked `ai`. Such a
// draft cannot enter review until a person saves their own version (review-routes.ts), so nothing
// it holds is published or sent without people accepting it.
import type { Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import type { CopySource, GeneratedCopy } from '../ai/index.ts';
import { aiMeta, approvedCore, brandSources, brandText, variantBody } from './ai-copy.ts';
import type { Actor } from './assets.ts';
import { findBrand } from './brands.ts';
import { CREATE } from './content-record.ts';
import type { FORMATS } from './draft-body.ts';
import { createDraft } from './drafts.ts';

export interface CampaignBrand {
  brand: { id: string; business_unit_id: string };
  core: { id: string; number: number };
  /** The Brand Core as data for the model. */
  text: string;
  sources: CopySource[];
  forbidden: string[];
}

/** The brand with its approved core; 'missing' = not in the create scope, 'no_core' = none. */
export async function campaignBrand(
  db: Queryable,
  access: Access,
  brandId: string,
): Promise<CampaignBrand | 'missing' | 'no_core'> {
  const brand = await findBrand(db, access, { id: brandId, permission: CREATE });
  if (!brand) return 'missing';
  const core = await approvedCore(db, brand.id);
  if (!core) return 'no_core';
  return {
    brand: { id: brand.id, business_unit_id: brand.business_unit_id },
    core: { id: core.id, number: core.number },
    text: brandText(core),
    sources: brandSources(core),
    forbidden: core.sections.words.forbidden,
  };
}

export interface AiDraftItem {
  title: string;
  format: (typeof FORMATS)[number];
  copy: GeneratedCopy;
}

/** One draft per item for the campaign; returns their ids in order. */
export async function startAiDrafts(
  tx: ClientBase,
  actor: Actor,
  input: {
    brand: CampaignBrand['brand'];
    /** The Brand Core version the copy was written with. */
    core: CampaignBrand['core'];
    campaignId: string;
    items: AiDraftItem[];
  },
) {
  const ids: string[] = [];
  for (const item of input.items) {
    const { draft } = await createDraft(tx, actor, {
      brand: input.brand,
      briefId: null,
      format: item.format,
      title: item.title,
      body: variantBody(item.copy.text),
      origin: { campaignId: input.campaignId, ideaId: null },
    });
    await tx.query('UPDATE cntn.draft_version SET ai = $2 WHERE draft_id = $1 AND number = 1', [
      draft.id,
      aiMeta(item.copy, input.core, item.copy.text),
    ]);
    ids.push(draft.id);
  }
  return ids;
}
