// Shared by the draft routes (T-315): the draft the caller may see, and the detail reply
// (draft + blocks of its current version + the people on it), ETag = draft version.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { assetActor } from './asset-http.ts';
import type { Block } from './draft-body.ts';
import { toDraftView } from './draft-schema.ts';
import { draftPeople, DRAFT_VIEW, findDraft, type DraftRow } from './drafts.ts';

export async function visibleDraft(pool: Pool, request: FastifyRequest, id: string) {
  const actor = assetActor(request);
  return actor ? findDraft(pool, actor.access, { id, permission: DRAFT_VIEW }) : undefined;
}

export async function sendDetail(
  reply: FastifyReply,
  pool: Pool,
  input: { draft: DraftRow; blocks: Block[]; status?: number },
) {
  const people = await draftPeople(pool, input.draft);
  return reply
    .code(input.status ?? 200)
    .header('etag', `"${input.draft.version}"`)
    .send({ ...toDraftView(input.draft), blocks: input.blocks, people });
}
