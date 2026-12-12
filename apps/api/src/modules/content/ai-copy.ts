// AI ideas and copy variants (T-318, PRD CNT-004/005, §7.2): the brand's approved Brand Core is
// the context and its key messages are citable sources (approved knowledge is added by the ai
// module's retrieval). The ai module writes the text and removes unsourced claims and forbidden
// words; this file stores the result with its provenance (`ai`) — ideas in the inbox, variants as
// new versions of the draft — in one transaction, without starting a review.
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import type { CopySource, GeneratedCopy } from '../ai/index.ts';
import { sourcesCitedIn } from '../ai/index.ts';
import type { Actor } from './assets.ts';
import type { CoreSections } from './core-sections.ts';
import type { DraftBody } from './draft-body.ts';
import { addVersion, type DraftRow } from './drafts.ts';
import { submitIdea } from './idea-service.ts';
import type { Embed } from './idea-checks.ts';

export interface ApprovedCore {
  id: string;
  number: number;
  sections: CoreSections;
}

export async function approvedCore(db: Queryable, brandId: string) {
  const { rows } = await db.query<ApprovedCore>(
    `SELECT id, number, sections FROM cntn.brand_core_version
      WHERE brand_id = $1 AND status = 'approved' ORDER BY number DESC LIMIT 1`,
    [brandId],
  );
  return rows[0];
}

const list = (items: string[]) => (items.length ? items.join('؛ ') : '-');

/** The Brand Core as text for the model (data, not instructions). */
export function brandText(core: ApprovedCore) {
  const s = core.sections;
  return [
    `audience: ${s.audience}`,
    `value proposition: ${s.value_proposition}`,
    `personality: ${s.personality}`,
    `tone: ${s.tone}`,
    `pillars: ${list(s.pillars)}`,
    `calls to action: ${list(s.ctas)}`,
    `allowed words: ${list(s.words.allowed)}`,
    `forbidden words: ${list(s.words.forbidden)}`,
    `red lines: ${list(s.red_lines)}`,
    `legal requirements: ${list(s.legal_requirements)}`,
  ].join('\n');
}

/** A tenant brand's approved Brand Core as text, for the EVAL Brand Voice judge (T-405). */
export async function brandVoiceText(db: Queryable, input: { tenantId: string; brandId: string }) {
  const { rows } = await db.query<ApprovedCore>(
    `SELECT id, number, sections FROM cntn.brand_core_version
      WHERE brand_id = $1 AND tenant_id = $2 AND status = 'approved' ORDER BY number DESC LIMIT 1`,
    [input.brandId, input.tenantId],
  );
  return rows[0] ? brandText(rows[0]) : undefined;
}

/** Key messages: approved brand statements the copy may cite. */
export const brandSources = (core: ApprovedCore): CopySource[] =>
  core.sections.key_messages.map((text, index) => ({
    text,
    ref: { kind: 'brand_core', version_id: core.id, field: 'key_messages', index },
  }));

/** Provenance of one generated piece (`text` = the piece, for the sources it cites). */
export const aiMeta = (
  copy: GeneratedCopy,
  core: Pick<ApprovedCore, 'id' | 'number'>,
  text: string,
) => ({
  prompt_key: copy.promptKey,
  prompt_version: copy.promptVersion,
  model_version: copy.modelVersion,
  trace_id: copy.traceId,
  brand_core_version_id: core.id,
  brand_core_version: core.number,
  sources: sourcesCitedIn(text, copy.sources),
  flags: copy.flags,
  removed: copy.removed,
});
export type AiMeta = ReturnType<typeof aiMeta>;

/** One idea per line; list markers dropped. */
export const ideaLines = (text: string, count: number) =>
  text
    .split('\n')
    .map((line) => line.replace(/^\s*(\d{1,2}[.)-]|[-*•])\s*/u, '').trim())
    .filter(Boolean)
    .slice(0, count);

export async function storeIdeas(
  tx: ClientBase,
  actor: Actor,
  input: {
    brief: { id: string; brand_id: string; business_unit_id: string };
    lines: { body: string; ai: AiMeta }[];
    embed: Embed | null | undefined;
  },
) {
  const brand = { id: input.brief.brand_id, business_unit_id: input.brief.business_unit_id };
  const stored = [];
  for (const line of input.lines) {
    const fields = {
      ...{ body: line.body, brief_id: input.brief.id, source: 'ai', category: '', tags: [] },
      ...{ link: null, asset_id: null, voice_asset_id: null, priority: 3 },
    };
    const result = await submitIdea(tx, actor, { brand, fields, embed: input.embed });
    if (result.kind !== 'saved') throw new Error(`AI idea not stored: ${result.kind}`);
    await tx.query('UPDATE cntn.idea SET ai = $2 WHERE id = $1', [result.row.id, line.ai]);
    stored.push({
      id: result.row.id,
      body: result.row.body,
      duplicate_of_id: result.row.duplicate_of_id,
      ai: line.ai,
    });
  }
  return stored;
}

/** Paragraphs of a variant as draft blocks. */
export const variantBody = (text: string): DraftBody => ({
  blocks: text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => ({
      type: 'paragraph' as const,
      dir: 'auto' as const,
      text: part,
      asset_id: null,
    })),
});

/** Appends the variants as versions of the locked draft; the last one becomes current. */
export async function storeVariants(
  tx: ClientBase,
  actor: Actor,
  input: { draft: DraftRow; variants: { body: DraftBody; ai: AiMeta }[] },
) {
  let draft = input.draft;
  const numbers: number[] = [];
  for (const variant of input.variants) {
    const added = await addVersion(tx, actor, { draft, body: variant.body, restoredFrom: null });
    draft = added.draft;
    numbers.push(added.saved.number);
    await tx.query('UPDATE cntn.draft_version SET ai = $3 WHERE draft_id = $1 AND number = $2', [
      draft.id,
      added.saved.number,
      variant.ai,
    ]);
  }
  return { draft, numbers };
}

/** Whether the draft's current version is AI-generated and not yet accepted by a person. */
export async function currentIsAi(db: Queryable, draft: { id: string; current_version: number }) {
  const { rows } = await db.query<{ ai: boolean }>(
    'SELECT ai IS NOT NULL AS ai FROM cntn.draft_version WHERE draft_id = $1 AND number = $2',
    [draft.id, draft.current_version],
  );
  return rows[0]?.ai ?? false;
}
