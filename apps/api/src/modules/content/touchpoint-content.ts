// Content side of a campaign touchpoint's run (T-325, PRD MKT-005): a touchpoint sends its content
// only while the draft's newest review is approved (approved, scheduled, published or exported) —
// never a version in review or rework — and sends that review's version. A channel post goes the
// T-324 way: a publication of that review for the touchpoint, which the publish job posts natively
// or hands off at once; a broadcast takes the version's plain text.
import type { Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import type { Block } from './draft-body.ts';
import { DRAFT_VIEW, findDraft } from './drafts.ts';
import { postText } from './publication-post.ts';
import { insertTouchpointPublication } from './publications.ts';

const APPROVED = ['approved', 'scheduled', 'published', 'exported'];
const BOT_CHANNELS = ['bale', 'telegram', 'rubika'];

/** Whether the caller may see the draft (a touchpoint may only name content its editor sees). */
export async function draftVisible(db: Queryable, access: Access, id: string) {
  return Boolean(await findDraft(db, access, { id, permission: DRAFT_VIEW }));
}

export interface ApprovedContent {
  reviewId: string;
  draftId: string;
  versionNumber: number;
  businessUnitId: string;
  title: string;
  text: string;
}

interface Row {
  review_id: string;
  draft_id: string;
  version_number: number;
  status: string;
  business_unit_id: string;
  title: string;
  blocks: Block[];
}

/** The approved content of each of the tenant's drafts among `draftIds` (others are left out). */
export async function approvedContents(
  db: Queryable,
  input: { tenantId: string; draftIds: string[] },
) {
  const { rows } = await db.query<Row>(
    `SELECT r.id AS review_id, d.id AS draft_id, r.version_number, r.status, d.business_unit_id,
            d.title, v.body -> 'blocks' AS blocks
       FROM cntn.draft d
       JOIN LATERAL (SELECT x.id, x.version_number, x.status FROM cntn.review x
                      WHERE x.draft_id = d.id
                      ORDER BY x.created_at DESC, x.id DESC LIMIT 1) r ON true
       JOIN cntn.draft_version v ON v.draft_id = d.id AND v.number = r.version_number
      WHERE d.id = ANY($1::uuid[]) AND d.tenant_id = $2`,
    [input.draftIds, input.tenantId],
  );
  const approved = rows.filter((row) => APPROVED.includes(row.status));
  return new Map(
    approved.map((row): [string, ApprovedContent] => [
      row.draft_id,
      {
        reviewId: row.review_id,
        draftId: row.draft_id,
        versionNumber: row.version_number,
        businessUnitId: row.business_unit_id,
        title: row.title,
        text: postText(row.blocks),
      },
    ]),
  );
}

export interface TouchpointPost {
  tenantId: string;
  touchpointId: string;
  content: ApprovedContent;
  accountId: string;
  chatId: string;
  /** The campaign owner: gets the manual publish card when the post cannot go out natively. */
  requestedBy: string;
}

/** The tenant's bot account (tenant-wide or of the draft's unit), as for a publication by hand. */
async function accountUsable(tx: ClientBase, post: TouchpointPost) {
  const { rows } = await tx.query(
    `SELECT 1 FROM chnl.account WHERE id = $1 AND tenant_id = $2 AND provider = ANY($3)
        AND (business_unit_id IS NULL OR business_unit_id = $4)`,
    [post.accountId, post.tenantId, BOT_CHANNELS, post.content.businessUnitId],
  );
  return rows.length === 1;
}

/** The touchpoint's publication id, or why there is none. */
export async function publishForTouchpoint(
  tx: ClientBase,
  post: TouchpointPost,
): Promise<{ id: string } | { refused: 'UNKNOWN_ACCOUNT' | 'DUPLICATE_PUBLICATION' }> {
  if (!(await accountUsable(tx, post))) return { refused: 'UNKNOWN_ACCOUNT' };
  const { content } = post;
  const row = await insertTouchpointPublication(tx, {
    tenantId: post.tenantId,
    requestedBy: post.requestedBy,
    touchpointId: post.touchpointId,
    review: {
      id: content.reviewId,
      draft_id: content.draftId,
      version_number: content.versionNumber,
    },
    businessUnitId: content.businessUnitId,
    target: { accountId: post.accountId, chatId: post.chatId, renderId: null },
  });
  return row ? { id: row.id } : { refused: 'DUPLICATE_PUBLICATION' };
}
