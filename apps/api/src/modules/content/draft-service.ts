// Starting a draft, saving a version or rolling back to an older one (T-315), each in one
// transaction: a saved draft is locked in the caller's edit scope, the If-Match version must be
// current, the brief must belong to the brand, and every image asset must still be usable
// (expired licence → 409 ASSET_LICENCE_EXPIRED, T-314). A version saved while the draft is in
// review, approval, approved or scheduled sends the new version back to review (T-316).
import type { ClientBase } from 'pg';
import type { Actor } from './assets.ts';
import { EDIT } from './content-record.ts';
import { checkBodyAssets, type DraftBody } from './draft-body.ts';
import {
  addVersion,
  createDraft,
  findDraft,
  findVersion,
  type DraftRow,
  type NewDraft,
  type VersionRow,
} from './drafts.ts';
import { reviewNewVersion } from './review.ts';

export type SaveResult =
  | { kind: 'saved'; draft: DraftRow; saved: VersionRow }
  | { kind: 'missing' }
  | { kind: 'stale' }
  | { kind: 'no_version' }
  | Refusal;

type Refusal = { kind: 'refused'; status: 409 | 422; code: string };

export async function startDraft(
  tx: ClientBase,
  actor: Actor,
  input: NewDraft,
): Promise<{ kind: 'created'; draft: DraftRow; saved: VersionRow } | Refusal> {
  if (input.briefId) {
    const { rows } = await tx.query('SELECT 1 FROM cntn.brief WHERE id = $1 AND brand_id = $2', [
      input.briefId,
      input.brand.id,
    ]);
    if (rows.length === 0) return { kind: 'refused', status: 422, code: 'UNKNOWN_BRIEF' };
  }
  const refused = await checkBodyAssets(tx, {
    tenantId: actor.access.tenantId,
    businessUnitId: input.brand.business_unit_id,
    body: input.body,
    at: new Date(),
  });
  if (refused) return { kind: 'refused', ...refused };
  return { kind: 'created', ...(await createDraft(tx, actor, input)) };
}

export type SaveInput = { id: string; version: number } & (
  { body: DraftBody } | { restoreFrom: number }
);

export async function saveVersion(
  tx: ClientBase,
  actor: Actor,
  input: SaveInput,
): Promise<SaveResult> {
  const draft = await findDraft(tx, actor.access, { id: input.id, permission: EDIT, lock: true });
  if (!draft) return { kind: 'missing' };
  if (Number(draft.version) !== input.version) return { kind: 'stale' };
  const source = 'restoreFrom' in input ? await findVersion(tx, draft.id, input.restoreFrom) : null;
  if ('restoreFrom' in input && !source) return { kind: 'no_version' };
  const body = source?.body ?? ('body' in input ? input.body : { blocks: [] });
  const refused = await checkBodyAssets(tx, {
    tenantId: actor.access.tenantId,
    businessUnitId: draft.business_unit_id,
    body,
    at: new Date(),
  });
  if (refused) return { kind: 'refused', ...refused };
  const restoredFrom = source ? source.number : null;
  const saved = await addVersion(tx, actor, { draft, body, restoredFrom });
  await reviewNewVersion(tx, actor, saved.draft);
  return { kind: 'saved', ...saved };
}
