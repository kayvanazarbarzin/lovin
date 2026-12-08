'use server';
// BFF actions of the content drafts (T-315): create, save a version, roll back, compare two
// versions and comment. Path parts are checked here; the API decides permission, scope, versions,
// assets and the block rules.
import {
  BLOCK_TYPES,
  DIRECTIONS,
  FORMATS,
  type Block,
  type DraftComment,
  type DraftDetail,
  type DraftDiff,
} from '../../../../features/content/draft-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
const isVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
const isBlock = (value: Block) =>
  typeof value === 'object' &&
  value !== null &&
  (BLOCK_TYPES as readonly string[]).includes(value.type) &&
  (DIRECTIONS as readonly string[]).includes(value.dir) &&
  typeof value.text === 'string' &&
  (value.asset_id === null || UUID.test(value.asset_id));
const withVersion = (version: number, body?: unknown): RequestInit => ({
  ...post(body),
  headers: {
    'if-match': `"${version}"`,
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
  },
});

export async function createDraft(input: {
  brand_id: string;
  format: string;
  title: string;
}): Promise<Outcome<DraftDetail>> {
  if (typeof input !== 'object' || input === null || typeof input.brand_id !== 'string')
    return invalid;
  if (!UUID.test(input.brand_id) || !(FORMATS as readonly string[]).includes(input.format))
    return invalid;
  return callApi('/drafts', post({ ...input, title: String(input.title) }));
}

export async function saveDraftVersion(
  id: string,
  version: number,
  blocks: Block[],
): Promise<Outcome<DraftDetail>> {
  if (!UUID.test(id) || !isVersion(version) || !Array.isArray(blocks) || !blocks.every(isBlock))
    return invalid;
  const body = blocks.map(({ type, dir, text, asset_id }) => ({ type, dir, text, asset_id }));
  return callApi(`/drafts/${id}/versions`, withVersion(version, { blocks: body }));
}

export async function rollbackDraft(
  id: string,
  version: number,
  number: number,
): Promise<Outcome<DraftDetail>> {
  if (!UUID.test(id) || !isVersion(version) || !isVersion(number)) return invalid;
  return callApi(`/drafts/${id}/versions/${number}/rollback`, withVersion(version));
}

export async function compareVersions(
  id: string,
  from: number,
  to: number,
): Promise<Outcome<DraftDiff>> {
  if (!UUID.test(id) || !isVersion(from) || !isVersion(to)) return invalid;
  return callApi(`/drafts/${id}/diff?from=${from}&to=${to}`);
}

export async function addDraftComment(
  id: string,
  body: string,
  mentions: string[],
): Promise<Outcome<DraftComment>> {
  if (!UUID.test(id) || typeof body !== 'string' || !Array.isArray(mentions)) return invalid;
  if (!mentions.every((item) => typeof item === 'string' && UUID.test(item))) return invalid;
  return callApi(`/drafts/${id}/comments`, post({ body, mentions }));
}
