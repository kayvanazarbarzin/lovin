// Publications of approved content (ADR-008 §1, PRD MKT-007/CNT-014, AT-04, T-324): one bot channel
// (channel account + chat id or @name) of a review's version, optionally with a finished render.
// scheduled → publishing (native post requested; a failed attempt shows its error while the
// gateway retries) → published (provider receipt) or failed (the send got stuck: it is never
// resent, a person checks the channel); scheduled → awaiting_manual (export bundle + "manual
// publish" card) → published with a person's evidence, which also settles a failed one;
// scheduled → cancelled when a new version supersedes the review. Every change writes an audit
// row and `content.publication.changed.v1`: as the user, or as the system for the publish job.
// A campaign touchpoint's publication (T-325) is due as soon as it exists and is not part of the
// review's publish step. A publication may have its own time (T-324c): it goes out at the later of
// that and the review's time; NULL = the review's.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import type { Actor } from './assets.ts';
import { recordContent } from './content-record.ts';

export const PUBLICATION_CHANGED = 'content.publication.changed.v1';
export const PUBLISH = 'content.draft.publish';
const JOB = 'content-publish';

export type PublicationStatus =
  'scheduled' | 'publishing' | 'published' | 'awaiting_manual' | 'failed' | 'cancelled';

/** What a person needs to post by hand: the text and the render's files (downloaded by number). */
export interface Bundle {
  text: string;
  render_id: string | null;
  files: { number: number; media_type: string }[];
}

export interface PublicationRow {
  id: string;
  tenant_id: string;
  business_unit_id: string;
  review_id: string;
  draft_id: string;
  version_number: number;
  account_id: string;
  provider: string;
  chat_id: string;
  render_id: string | null;
  status: PublicationStatus;
  method: 'native' | 'manual' | null;
  provider_ref: string | null;
  bundle: Bundle | null;
  task_id: string | null;
  evidence_url: string | null;
  evidence_attachment_id: string | null;
  evidence_by: string | null;
  evidence_at: Date | null;
  error: string | null;
  requested_by: string;
  touchpoint_id: string | null;
  publish_at: Date | null;
  version: string;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `p.id, p.tenant_id, p.business_unit_id, p.review_id, p.draft_id, p.version_number,
  p.account_id, (SELECT a.provider FROM chnl.account a WHERE a.id = p.account_id) AS provider,
  p.chat_id, p.render_id, p.status, p.method, p.provider_ref, p.bundle, p.task_id, p.evidence_url,
  p.evidence_attachment_id, p.evidence_by, p.evidence_at, p.error, p.requested_by, p.touchpoint_id,
  p.publish_at, p.version, p.created_at, p.updated_at`;

export interface NewPublication {
  review: { id: string; draft_id: string; version_number: number };
  businessUnitId: string;
  target: { accountId: string; chatId: string; renderId: string | null; publishAt?: Date | null };
}

/** Inserts a row; undefined when the review already has this target (or the touchpoint a row). */
async function insertRow(
  tx: ClientBase,
  input: NewPublication & { tenantId: string; requestedBy: string; touchpointId: string | null },
) {
  const { review, target } = input;
  const { rows } = await tx.query<PublicationRow>(
    `INSERT INTO cntn.publication AS p (tenant_id, business_unit_id, review_id, draft_id,
       version_number, account_id, chat_id, render_id, requested_by, touchpoint_id, publish_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT DO NOTHING RETURNING ${COLUMNS}`,
    [
      input.tenantId,
      input.businessUnitId,
      review.id,
      review.draft_id,
      review.version_number,
      target.accountId,
      target.chatId,
      target.renderId,
      input.requestedBy,
      input.touchpointId,
      target.publishAt ?? null,
    ],
  );
  return rows[0];
}

/** The new row, or undefined when the review already has this target. */
export async function insertPublication(tx: ClientBase, actor: Actor, input: NewPublication) {
  const by = { tenantId: actor.access.tenantId, requestedBy: actor.actorId, touchpointId: null };
  const row = await insertRow(tx, { ...input, ...by });
  if (row) await recordPublication(tx, row, { action: PUBLISH, actor });
  return row;
}

/** A campaign touchpoint's publication, written by the campaign run (system actor). */
export async function insertTouchpointPublication(
  tx: ClientBase,
  input: NewPublication & { tenantId: string; requestedBy: string; touchpointId: string },
) {
  const row = await insertRow(tx, input);
  if (row) await recordPublication(tx, row, { action: PUBLISH, actor: null });
  return row;
}

export async function listPublications(db: Queryable, draftId: string) {
  const { rows } = await db.query<PublicationRow>(
    `SELECT ${COLUMNS} FROM cntn.publication p WHERE p.draft_id = $1
      ORDER BY p.created_at DESC, p.id`,
    [draftId],
  );
  return rows;
}

/** One publication, unscoped (callers check the draft); `lock` takes the row lock. */
export async function findPublication(db: Queryable, id: string, lock = false) {
  const { rows } = await db.query<PublicationRow>(
    `SELECT ${COLUMNS} FROM cntn.publication p WHERE p.id = $1${lock ? ' FOR UPDATE' : ''}`,
    [id],
  );
  return rows[0];
}

type Change = Partial<
  Pick<
    PublicationRow,
    | 'status'
    | 'method'
    | 'provider_ref'
    | 'bundle'
    | 'task_id'
    | 'evidence_url'
    | 'evidence_attachment_id'
    | 'evidence_by'
    | 'evidence_at'
    | 'error'
    | 'publish_at'
  >
>;

/** Updates a locked row (column names come from code, never input). */
export async function changePublication(tx: ClientBase, row: PublicationRow, change: Change) {
  const names = Object.keys(change) as (keyof Change)[];
  const values = names.map((name) =>
    name === 'bundle' ? JSON.stringify(change[name]) : change[name],
  );
  const sets = names.map((name, index) => `${name} = $${index + 2}`);
  const { rows } = await tx.query<PublicationRow>(
    `UPDATE cntn.publication AS p SET ${[...sets, 'version = p.version + 1', 'updated_at = now()'].join(', ')}
      WHERE p.id = $1 RETURNING ${COLUMNS}`,
    [row.id, ...values],
  );
  const updated = rows[0];
  if (!updated) throw new Error('publication not updated');
  return updated;
}

const payloadOf = (row: PublicationRow) => ({
  publication_id: row.id,
  review_id: row.review_id,
  draft_id: row.draft_id,
  version_number: row.version_number,
  account_id: row.account_id,
  status: row.status,
  method: row.method,
  publish_at: row.publish_at?.toISOString() ?? null,
});

/** Audit + event; `actor` null = the publish job. */
export async function recordPublication(
  tx: ClientBase,
  row: PublicationRow,
  change: { action: string; actor: Actor | null },
) {
  const own = row.publish_at ? { publish_at: row.publish_at.toISOString() } : {};
  const changes = { status: row.status, method: row.method, error: row.error, ...own };
  const entry = { id: row.id, version: Number(row.version), action: change.action };
  if (change.actor) {
    const payload = payloadOf(row);
    await recordContent(tx, change.actor, { entity: 'publication', ...entry, changes, payload });
    return;
  }
  const correlationId = randomUUID();
  await writeAudit(tx, {
    tenant_id: row.tenant_id,
    actor_type: 'system',
    actor_id: JOB,
    action: change.action,
    entity_type: 'content.publication',
    entity_id: row.id,
    changes,
    outcome: 'success',
    correlation_id: correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: row.tenant_id,
      event_type: PUBLICATION_CHANGED,
      schema_version: 1,
      aggregate_type: 'publication',
      aggregate_id: row.id,
      aggregate_version: entry.version,
      correlation_id: correlationId,
      actor: { type: 'service', id: JOB },
      payload: payloadOf(row),
    }),
  );
}

/** A superseded review's publications that have not started are cancelled (not a campaign's). */
export async function cancelPublications(tx: ClientBase, actor: Actor, reviewId: string) {
  const { rows } = await tx.query<PublicationRow>(
    `UPDATE cntn.publication AS p SET status = 'cancelled', version = p.version + 1,
            updated_at = now()
      WHERE p.review_id = $1 AND p.status = 'scheduled' AND p.touchpoint_id IS NULL
      RETURNING ${COLUMNS}`,
    [reviewId],
  );
  for (const row of rows) await recordPublication(tx, row, { action: 'content.draft.edit', actor });
}

/**
 * The publish step's outcome once every publication of the review has a receipt or evidence:
 * `published` when all went out natively, `exported` when one needed a manual post; null while
 * any is not done (or there is none). Campaign touchpoints' publications do not count.
 */
export async function publicationOutcome(db: Queryable, reviewId: string) {
  const { rows } = await db.query<{ total: number; done: number; manual: number }>(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE status = 'published')::int AS done,
            count(*) FILTER (WHERE method = 'manual')::int AS manual
       FROM cntn.publication
      WHERE review_id = $1 AND status <> 'cancelled' AND touchpoint_id IS NULL`,
    [reviewId],
  );
  const counts = rows[0];
  if (!counts || counts.total === 0 || counts.done < counts.total) return null;
  return counts.manual > 0 ? 'exported' : 'published';
}

/**
 * Locks the review's own publications (the publish job skips locked rows, and a post it is
 * starting is waited for) and tells whether one has started (T-324b).
 */
export async function lockPublicationsStarted(tx: ClientBase, reviewId: string) {
  const { rows } = await tx.query<{ status: PublicationStatus }>(
    `SELECT status FROM cntn.publication
      WHERE review_id = $1 AND touchpoint_id IS NULL FOR UPDATE`,
    [reviewId],
  );
  return rows.some((row) => row.status !== 'scheduled' && row.status !== 'cancelled');
}
