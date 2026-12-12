// Landing pages (ADR-008 option C, T-321): `apps/web` renders a `landing` draft around a public
// lead form, and only a version that went through approval (BPM-CONTENT-01) is ever shown.
import type { Queryable } from '@lavin/events';
import type { DraftBody } from './draft-body.ts';

/** Review states of a version that passed approval. */
const APPROVED = ['approved', 'scheduled', 'published', 'exported'];

/** The business unit of a `landing` draft of the tenant, or null (missing or another format). */
export async function landingDraftUnit(
  db: Queryable,
  input: { tenantId: string; draftId: string },
): Promise<string | null> {
  const { rows } = await db.query<{ business_unit_id: string }>(
    `SELECT business_unit_id FROM cntn.draft
      WHERE id = $1 AND tenant_id = $2 AND format = 'landing'`,
    [input.draftId, input.tenantId],
  );
  return rows[0]?.business_unit_id ?? null;
}

/**
 * Title, every block (type, direction, text — an image block's text is its alt text) and the
 * approval time of the newest approved version, or null when none is approved yet (T-512, T-513).
 */
export async function approvedLandingContent(
  db: Queryable,
  input: { tenantId: string; draftId: string },
) {
  const { rows } = await db.query<{ title: string; body: DraftBody; approved_at: Date }>(
    `SELECT d.title, v.body, r.updated_at AS approved_at
       FROM cntn.review r
       JOIN cntn.draft d ON d.id = r.draft_id
       JOIN cntn.draft_version v ON v.draft_id = r.draft_id AND v.number = r.version_number
      WHERE r.draft_id = $1 AND r.tenant_id = $2 AND r.status = ANY($3)
      ORDER BY r.version_number DESC, r.updated_at DESC LIMIT 1`,
    [input.draftId, input.tenantId, APPROVED],
  );
  const row = rows[0];
  if (!row) return null;
  const blocks = row.body.blocks.map(({ type, dir, text }) => ({ type, dir, text }));
  return { title: row.title, blocks, approved_at: row.approved_at };
}

/**
 * Title and text blocks of the newest approved version, or null when no version is approved yet.
 * Image blocks are left out: public pages have no signed asset URLs yet.
 */
export async function approvedLanding(db: Queryable, input: { tenantId: string; draftId: string }) {
  const landing = await approvedLandingContent(db, input);
  if (!landing) return null;
  return { title: landing.title, blocks: landing.blocks.filter((block) => block.type !== 'image') };
}
