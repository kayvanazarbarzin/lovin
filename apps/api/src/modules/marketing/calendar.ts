// Marketing side of the shared calendar (PRD MKT-004, T-323): touchpoints with a time in the range
// whose campaign is in the caller's view scope, with `editable` = the caller may move it (campaign
// edit scope, campaign not yet sent for approval or approved (T-325), touchpoint still planned or
// scheduled; the move is the touchpoint PATCH). Also the campaign checks content needs (names of
// visible campaigns, visibility for batch drafts).
import type { Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import { campaignScope, EDITABLE } from './campaigns.ts';
import { EDIT, VIEW } from './records.ts';

export interface TouchpointItemRow {
  id: string;
  campaign_id: string;
  campaign_name: string;
  channel: string;
  content_draft_id: string | null;
  scheduled_at: Date;
  status: string;
  version: string;
  editable: boolean;
}

export async function calendarTouchpoints(
  db: Queryable,
  access: Access,
  range: { from: Date; to: Date },
) {
  const view = campaignScope(access, VIEW, 4);
  const edit = campaignScope(access, EDIT, 4 + view.values.length);
  const stages = 4 + view.values.length + edit.values.length;
  const { rows } = await db.query<TouchpointItemRow>(
    `SELECT x.id, x.campaign_id, c.name AS campaign_name, x.channel, x.content_draft_id,
            x.scheduled_at, x.status, x.version,
            (x.status IN ('planned', 'scheduled') AND c.status = ANY($${stages}::text[])
              AND ${edit.text}) AS editable
       FROM mktg.touchpoint x JOIN mktg.campaign c ON c.id = x.campaign_id
      WHERE x.tenant_id = $1 AND x.scheduled_at >= $2 AND x.scheduled_at < $3 AND ${view.text}
      ORDER BY x.scheduled_at, x.id LIMIT 1000`,
    [access.tenantId, range.from, range.to, ...view.values, ...edit.values, [...EDITABLE]],
  );
  return rows;
}

/** Names of the campaigns among `ids` that the caller may see. */
export async function visibleCampaignNames(db: Queryable, access: Access, ids: string[]) {
  if (ids.length === 0) return new Map<string, string>();
  const view = campaignScope(access, VIEW, 2);
  const { rows } = await db.query<{ id: string; name: string }>(
    `SELECT c.id, c.name FROM mktg.campaign c WHERE c.id = ANY($1::uuid[]) AND ${view.text}`,
    [ids, ...view.values],
  );
  return new Map(rows.map((row) => [row.id, row.name]));
}

export async function campaignVisible(db: Queryable, access: Access, id: string) {
  return (await visibleCampaignNames(db, access, [id])).size === 1;
}
