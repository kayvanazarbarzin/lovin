// Published content targets for other modules' reports (T-327): every publication of the tenant
// that is `published` (a native post with its receipt or a manual one with evidence), with when it
// went out — the evidence time for a manual post, else the receipt's update — and the campaign it
// belongs to (its touchpoint's, else the draft's).
import type { Queryable } from '@lavin/events';

export interface PublishedTarget {
  id: string;
  business_unit_id: string;
  draft_id: string;
  account_id: string;
  chat_id: string;
  touchpoint_id: string | null;
  draft_campaign_id: string | null;
  published_at: Date;
}

export async function publishedTargets(
  db: Queryable,
  input: { tenantId: string; since: Date },
): Promise<PublishedTarget[]> {
  const { rows } = await db.query<PublishedTarget>(
    `SELECT p.id, p.business_unit_id, p.draft_id, p.account_id, p.chat_id, p.touchpoint_id,
            d.campaign_id AS draft_campaign_id, COALESCE(p.evidence_at, p.updated_at) AS published_at
       FROM cntn.publication p JOIN cntn.draft d ON d.id = p.draft_id
      WHERE p.tenant_id = $1 AND p.status = 'published'
        AND COALESCE(p.evidence_at, p.updated_at) >= $2
      ORDER BY p.id`,
    [input.tenantId, input.since],
  );
  return rows;
}
