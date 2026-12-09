// The publish job the worker runs (T-324, PRD MKT-007/CNT-014, AT-04, AT-13). At its publication
// time (the review's, or the later of that and its own, T-324c) each scheduled publication either
// becomes a native channel post or a manual handoff, in one transaction with its outbox event. A native post is a `message.send.requested.v1`
// with client_msg_id = the publication id, so the channel gateway sends it at most once whatever
// crashes or redeliveries happen (its claim keeps a crashed send `queued`, later `stuck`, never
// resending it). The job then reads the gateway's receipt: `sent` → published with the provider
// reference; `failed` → still publishing, with the error shown (the gateway retries it, also hours
// later behind an open circuit breaker); a send the gateway's consumer gave up on (dead letter) →
// still publishing, with the dead letter's error shown (a replay of it may still post, T-324b);
// `stuck` → failed, final (the provider may or may not have it; only a person settles it, with
// evidence); `manual_handoff`/`unsupported` → manual handoff,
// as when the capability was missing at publication time. A handoff stores the
// export bundle and opens a "manual publish" card for the requester on the content board; only
// evidence ends it (publication-routes.ts). When the last publication of a review is published,
// the review's publish card is closed (publication-close.ts; a failed close is retried there). A
// campaign touchpoint's publication (T-325) is due at once and never closes the review's publish
// card.
import { randomUUID } from 'node:crypto';
import {
  SEND_REQUESTED_EVENT,
  outboundReceipt,
  type OutboundReceipt,
} from '@lavin/channel-gateway';
import { createEvent, deadLetterError, writeOutbox } from '@lavin/events';
import { t } from '@lavin/i18n';
import type { ClientBase, Pool } from 'pg';
import { transaction } from '../../db.ts';
import { openSystemTask, type BpmEngine } from '../tasks/index.ts';
import { CONTENT_BOARD } from './idea-task.ts';
import { closePublishStep, requesterCaller } from './publication-close.ts';
import {
  attachmentOf,
  nativeRefusal,
  postOf,
  type Account,
  type Post,
} from './publication-post.ts';
import {
  changePublication,
  findPublication,
  recordPublication,
  type PublicationRow,
} from './publications.ts';

export interface PublishJobDeps {
  pool: Pool;
  tenantId: string;
  /** Closes a review's publish card once all its publications are done. */
  engine: BpmEngine;
}

const SETTLE_BATCH = 100;
const SUCCESS = new Set(['sent', 'delivered', 'read']);
const HANDOFF = new Set(['manual_handoff', 'unsupported']);
/** Sends the gateway will never retry. */
const FINAL = new Set(['stuck', 'suppressed']);
/** Sends that may still go out (a retry, a replay of the dead letter): only the error is shown. */
const ERROR_ONLY: Partial<Record<string, string>> = {
  failed: 'content.publication.retrying',
  dead_lettered: 'content.publication.dead_lettered',
};

/** The oldest due scheduled publication of the tenant, locked, with its account: a campaign's at
 * once, a review's at the later of the review's time and its own (T-324c). */
async function claimDue(tx: ClientBase, tenantId: string) {
  const { rows } = await tx.query<{ id: string } & Account>(
    `SELECT p.id, a.status, a.capabilities FROM cntn.publication p
       JOIN cntn.review r ON r.id = p.review_id
       JOIN chnl.account a ON a.id = p.account_id
      WHERE p.tenant_id = $1 AND p.status = 'scheduled'
        AND (p.touchpoint_id IS NOT NULL OR (r.status = 'scheduled' AND r.publish_at <= now()
          AND (p.publish_at IS NULL OR p.publish_at <= now())))
      ORDER BY p.created_at LIMIT 1 FOR UPDATE OF p SKIP LOCKED`,
    [tenantId],
  );
  const due = rows[0];
  const publication = due ? await findPublication(tx, due.id) : undefined;
  return due && publication ? { publication, account: due } : null;
}

async function requestPost(tx: ClientBase, publication: PublicationRow, post: Post) {
  const row = await changePublication(tx, publication, { status: 'publishing', method: 'native' });
  const attachment = attachmentOf(post);
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: row.tenant_id,
      event_type: SEND_REQUESTED_EVENT,
      schema_version: 1,
      aggregate_type: 'publication',
      aggregate_id: row.id,
      aggregate_version: Number(row.version),
      correlation_id: randomUUID(),
      actor: { type: 'service', id: 'content-publish' },
      payload: {
        channel: row.provider,
        account_id: row.account_id,
        chat_id: row.chat_id,
        target: 'channel',
        text: post.bundle.text,
        ...(attachment ? { attachment } : {}),
        client_msg_id: row.id,
      },
    }),
  );
  await recordPublication(tx, row, { action: 'content.publication.post', actor: null });
}

/** Export bundle + "manual publish" card; the publication waits for evidence. */
async function handOff(
  tx: ClientBase,
  publication: PublicationRow,
  input: { post: Post; reason: string },
) {
  const { rows } = await tx.query<{ title: string }>('SELECT title FROM cntn.draft WHERE id = $1', [
    publication.draft_id,
  ]);
  const title = t('content.publication.manualTitle', {
    title: rows[0]?.title ?? '',
    channel: publication.chat_id,
  });
  const taskId = await openSystemTask(tx, {
    tenantId: publication.tenant_id,
    boardKey: CONTENT_BOARD,
    title,
    description: input.post.bundle.text,
    related: { type: 'content_publication', id: publication.id },
    actorId: 'content-publish',
    correlationId: randomUUID(),
    user: { id: publication.requested_by, businessUnitId: publication.business_unit_id },
  });
  const row = await changePublication(tx, publication, {
    status: 'awaiting_manual',
    method: 'manual',
    bundle: input.post.bundle,
    task_id: taskId,
    error: input.reason.slice(0, 500),
  });
  await recordPublication(tx, row, { action: 'content.publication.hand_off', actor: null });
}

/** One due publication posted or handed off; false when none was due. */
async function dispatchDue(deps: PublishJobDeps) {
  return transaction(deps.pool, async (tx) => {
    const due = await claimDue(tx, deps.tenantId);
    if (!due) return false;
    const post = await postOf(tx, due.publication);
    const reason = nativeRefusal(due.account, post);
    if (reason) await handOff(tx, due.publication, { post, reason });
    else await requestPost(tx, due.publication, post);
    return true;
  });
}

type Settled = 'published' | 'changed' | 'unchanged';

/** Applies the gateway's receipt to a native publication (locked, re-read). */
async function applyReceipt(
  tx: ClientBase,
  id: string,
  receipt: OutboundReceipt,
): Promise<Settled> {
  const publication = await findPublication(tx, id, true);
  if (publication?.status !== 'publishing') return 'unchanged';
  if (HANDOFF.has(receipt.status)) {
    const post = await postOf(tx, publication);
    await handOff(tx, publication, { post, reason: receipt.error ?? receipt.status });
    return 'changed';
  }
  if (SUCCESS.has(receipt.status) && receipt.providerRef) {
    const change = { status: 'published' as const, provider_ref: receipt.providerRef };
    const row = await changePublication(tx, publication, change);
    await recordPublication(tx, row, { action: 'content.publication.published', actor: null });
    return 'published';
  }
  const error = `${receipt.status}: ${receipt.error ?? 'no provider answer'}`.slice(0, 500);
  const final = FINAL.has(receipt.status);
  const action = final ? 'content.publication.failed' : ERROR_ONLY[receipt.status];
  if (!action || publication.error === error) return 'unchanged';
  const row = await changePublication(
    tx,
    publication,
    final ? { status: 'failed', error } : { error },
  );
  await recordPublication(tx, row, { action, actor: null });
  return 'changed';
}

async function closeFor(
  deps: PublishJobDeps,
  publication: { review_id: string; requested_by: string },
) {
  const input = { tenantId: deps.tenantId, userId: publication.requested_by };
  const caller = await requesterCaller(deps.pool, input);
  if (caller) await closePublishStep(deps, caller, publication.review_id);
}

/** The gateway's receipt of a native post, or its dead letter when the gateway gave up before
 * sending or after failed attempts; null while in flight. */
async function receiptOf(deps: PublishJobDeps, row: PublicationRow) {
  const receipt = await outboundReceipt(deps.pool, {
    tenantId: deps.tenantId,
    accountId: row.account_id,
    chatId: row.chat_id,
    clientMsgId: row.id,
  });
  if (receipt && receipt.status !== 'failed') return receipt.status === 'queued' ? null : receipt;
  const error = await deadLetterError(deps.pool, {
    tenantId: deps.tenantId,
    eventType: SEND_REQUESTED_EVENT,
    aggregateType: 'publication',
    aggregateId: row.id,
  });
  return error ? { status: 'dead_lettered', providerRef: null, error } : receipt;
}

/** Receipts of native posts in flight. */
async function settleSends(deps: PublishJobDeps) {
  const { rows } = await deps.pool.query<PublicationRow>(
    `SELECT p.id, p.account_id, p.chat_id, p.review_id, p.requested_by, p.touchpoint_id
       FROM cntn.publication p
      WHERE p.tenant_id = $1 AND p.status = 'publishing'
      ORDER BY p.updated_at LIMIT $2`,
    [deps.tenantId, SETTLE_BATCH],
  );
  let changed = false;
  for (const row of rows) {
    const receipt = await receiptOf(deps, row);
    if (!receipt) continue;
    const settled = await transaction(deps.pool, (tx) => applyReceipt(tx, row.id, receipt));
    if (settled === 'published' && !row.touchpoint_id) await closeFor(deps, row);
    changed ||= settled !== 'unchanged';
  }
  return changed;
}

/** One pass; true when something changed (more may be waiting). */
export async function publishDueContent(deps: PublishJobDeps): Promise<boolean> {
  const dispatched = await dispatchDue(deps);
  const settled = await settleSends(deps);
  return dispatched || settled;
}
