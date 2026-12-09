// Content items of the shared calendar (PRD MKT-004/CNT-010, T-323): reviews with a publication time
// in the range — awaiting re-approval, approved with a proposed time, scheduled, published or
// exported — of drafts in the caller's draft-view scope, plus approved reviews still without a
// time (the list to schedule from). `editable` = the caller may schedule or move it: an approved or
// scheduled review of a draft in the caller's publish scope.
import type { Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import { ownedScope } from './content-record.ts';
import { DRAFT_VIEW } from './drafts.ts';

const PUBLISH = 'content.draft.publish';
const DATED = "('in_approval', 'approved', 'scheduled', 'published', 'exported')";

export interface ContentItemRow {
  review_id: string;
  draft_id: string;
  title: string;
  format: string;
  campaign_id: string | null;
  status: string;
  publish_at: Date | null;
  version: string;
  editable: boolean;
}

/** SELECT list and scopes; `first` = number of the first scope parameter. */
function select(access: Access, first: number) {
  const view = ownedScope(access, DRAFT_VIEW, first);
  const publish = ownedScope(access, PUBLISH, first + view.values.length);
  const text = `SELECT r.id AS review_id, x.id AS draft_id, x.title, x.format, x.campaign_id,
      r.status, r.publish_at, r.version,
      (r.status IN ('approved', 'scheduled') AND ${publish.text}) AS editable
    FROM cntn.review r JOIN cntn.draft x ON x.id = r.draft_id`;
  return { text, view: view.text, values: [...view.values, ...publish.values] };
}

export async function calendarContent(
  db: Queryable,
  access: Access,
  range: { from: Date; to: Date },
) {
  const query = select(access, 4);
  const { rows } = await db.query<ContentItemRow>(
    `${query.text}
      WHERE r.tenant_id = $1 AND r.publish_at >= $2 AND r.publish_at < $3
        AND r.status IN ${DATED} AND ${query.view}
      ORDER BY r.publish_at, r.id LIMIT 1000`,
    [access.tenantId, range.from, range.to, ...query.values],
  );
  return rows;
}

export async function unscheduledContent(db: Queryable, access: Access) {
  const query = select(access, 2);
  const { rows } = await db.query<ContentItemRow>(
    `${query.text}
      WHERE r.tenant_id = $1 AND r.status = 'approved' AND r.publish_at IS NULL AND ${query.view}
      ORDER BY r.updated_at DESC, r.id LIMIT 200`,
    [access.tenantId, ...query.values],
  );
  return rows;
}
