// Idea create/edit steps (T-313): reference checks, normalized text + optional embedding,
// duplicate candidates, then the write — all inside the caller's transaction.
import type { ClientBase } from 'pg';
import type { Actor } from './assets.ts';
import { EDIT } from './content-record.ts';
import { checkRefs, embedIdea, findDuplicates, type Candidate, type Embed } from './idea-checks.ts';
import { normalizeIdea } from './idea-text.ts';
import {
  createIdea,
  findIdea,
  writeIdeaEdit,
  type IdeaEdit,
  type IdeaFields,
  type IdeaRow,
  type TextMatch,
} from './ideas.ts';

type Brand = { id: string; business_unit_id: string };

async function matchText(
  tx: ClientBase,
  actor: Actor,
  input: { unitId: string; body: string; embed: Embed | null | undefined; excludeId?: string },
): Promise<{ match: TextMatch; duplicates: Candidate[] }> {
  const normalized = normalizeIdea(input.body);
  const vector = await embedIdea(input.embed, input.body);
  const duplicates = await findDuplicates(tx, actor.access, {
    unitId: input.unitId,
    normalized,
    vector,
    ...(input.excludeId ? { excludeId: input.excludeId } : {}),
  });
  return { match: { normalized, vector, best: duplicates[0] }, duplicates };
}

export type IdeaResult =
  | { kind: 'saved'; row: IdeaRow; duplicates?: Candidate[] }
  | { kind: 'missing' }
  | { kind: 'stale' }
  | { kind: 'converted' }
  | { kind: 'invalid'; code: string };

export async function submitIdea(
  tx: ClientBase,
  actor: Actor,
  input: { brand: Brand; fields: IdeaFields; embed: Embed | null | undefined },
): Promise<IdeaResult> {
  const { brand, fields } = input;
  const refs = { brandId: brand.id, unitId: brand.business_unit_id, briefId: fields.brief_id };
  const refused = await checkRefs(tx, {
    ...refs,
    assetId: fields.asset_id,
    voiceAssetId: fields.voice_asset_id,
  });
  if (refused) return { kind: 'invalid', code: refused };
  const text = { unitId: brand.business_unit_id, body: fields.body, embed: input.embed };
  const { match, duplicates } = await matchText(tx, actor, text);
  const row = await createIdea(tx, actor, { brand, fields, match });
  return { kind: 'saved', row, duplicates };
}

export async function editIdea(
  tx: ClientBase,
  actor: Actor,
  input: {
    id: string;
    version: number;
    fields: IdeaEdit['fields'];
    embed: Embed | null | undefined;
  },
): Promise<IdeaResult> {
  const current = await findIdea(tx, actor.access, { id: input.id, permission: EDIT, lock: true });
  if (!current) return { kind: 'missing' };
  if (Number(current.version) !== input.version) return { kind: 'stale' };
  if (current.status === 'converted') return { kind: 'converted' };
  const fields = input.fields as Partial<IdeaFields>;
  const refused = await checkRefs(tx, {
    brandId: current.brand_id,
    unitId: current.business_unit_id,
    briefId: fields.brief_id,
    assetId: fields.asset_id,
    voiceAssetId: fields.voice_asset_id,
  });
  if (refused) return { kind: 'invalid', code: refused };
  if (typeof fields.body !== 'string' || fields.body === current.body) {
    const row = await writeIdeaEdit(tx, actor, { id: current.id, edit: { fields: input.fields } });
    return { kind: 'saved', row };
  }
  const text = { unitId: current.business_unit_id, body: fields.body, embed: input.embed };
  const { match, duplicates } = await matchText(tx, actor, { ...text, excludeId: current.id });
  const row = await writeIdeaEdit(tx, actor, {
    id: current.id,
    edit: { fields: input.fields, match },
  });
  return { kind: 'saved', row, duplicates };
}
