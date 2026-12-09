// The campaign run the worker repeats (T-325, PRD MKT-005): at its time, a planned touchpoint of a
// campaign that is approved (scheduled or running) and whose content is approved (newest review
// approved, scheduled, published or exported) is handed over exactly once — to its segment as a
// broadcast (T-211: consent, address and frequency cap per recipient; the audience is the segment's
// contacts in the campaign owner's scope now), or as a channel post to `chat_id` through a content
// publication (T-324: native post or manual handoff at once). Touchpoints without content, account
// or target are plan items and never run; one whose content is not approved yet waits (without
// holding back the others). Only the touchpoint that runs is locked, with its campaign, and it
// leaves `planned` in the same transaction as the broadcast or publication (both unique per
// touchpoint), so nothing is sent twice. A refusal ends the touchpoint `failed` with the reason. `now` is a clock for tests.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import type { ClientBase, Pool } from 'pg';
import { transaction } from '../../db.ts';
import { createTouchpointBroadcast } from '../broadcasts/index.ts';
import { approvedContents, publishForTouchpoint, type ApprovedContent } from '../content/index.ts';
import { PUBLISH } from './campaign-review.ts';
import { recordSystemChange } from './records.ts';
import { segmentContacts } from './segment-audience.ts';
import { eventPayload, setRunOutcome } from './touchpoints.ts';

export interface CampaignRunDeps {
  pool: Pool;
  tenantId: string;
  now?: () => Date;
}

interface Due {
  id: string;
  channel: string;
  channel_account_id: string;
  content_draft_id: string;
  segment_version_id: string | null;
  chat_id: string | null;
  owner_id: string;
  approved_by: string | null;
}

const PAGE = 100;
const BOT_CHANNELS = ['bale', 'telegram', 'rubika'];
/** A due, runnable touchpoint of an approved campaign ($1 tenant, $2 now). */
const RUNNABLE = `x.tenant_id = $1 AND x.status = 'planned' AND x.scheduled_at <= $2
  AND c.status IN ('scheduled', 'running')
  AND x.content_draft_id IS NOT NULL AND x.channel_account_id IS NOT NULL
  AND (x.segment_version_id IS NOT NULL OR x.chat_id IS NOT NULL)`;

interface Candidate {
  id: string;
  content_draft_id: string;
  /** `scheduled_at` as text: exact to the microsecond, so the next page starts right after it. */
  position: string;
}

/** One page of due touchpoints after `after`, oldest first, unlocked. */
async function candidates(
  pool: Pool,
  input: { tenantId: string; now: Date; after: Candidate | undefined },
) {
  const { rows } = await pool.query<Candidate>(
    `SELECT x.id, x.content_draft_id, x.scheduled_at::text AS position
       FROM mktg.touchpoint x JOIN mktg.campaign c ON c.id = x.campaign_id
      WHERE ${RUNNABLE}
        AND ($3::timestamptz IS NULL OR (x.scheduled_at, x.id) > ($3::timestamptz, $4::uuid))
      ORDER BY x.scheduled_at, x.id LIMIT ${PAGE}`,
    [input.tenantId, input.now, input.after?.position ?? null, input.after?.id ?? null],
  );
  return rows;
}

/** The touchpoint, locked with its campaign, if it is still due and runnable and not taken. */
async function claim(tx: ClientBase, input: { tenantId: string; now: Date; id: string }) {
  const { rows } = await tx.query<Due>(
    `SELECT x.id, x.channel, x.channel_account_id, x.content_draft_id, x.segment_version_id,
            x.chat_id, c.owner_id, c.approved_by
       FROM mktg.touchpoint x JOIN mktg.campaign c ON c.id = x.campaign_id
      WHERE ${RUNNABLE} AND x.id = $3
      FOR UPDATE OF x SKIP LOCKED FOR SHARE OF c SKIP LOCKED`,
    [input.tenantId, input.now, input.id],
  );
  return rows[0];
}

/** The campaign owner's access now (null when the profile is gone or disabled). */
async function ownerAccess(pool: Pool, input: { tenantId: string; userId: string }) {
  const { rows } = await pool.query<{ keycloak_sub: string }>(
    'SELECT keycloak_sub FROM orgs.user_profile WHERE id = $1 AND tenant_id = $2',
    [input.userId, input.tenantId],
  );
  const subject = rows[0]?.keycloak_sub;
  if (!subject) return null;
  const principal = { kind: 'user' as const, subject, tenantId: input.tenantId, groups: [] };
  const access = await loadAccess(pool, principal);
  return access.userId === input.userId ? access : null;
}

type Run = { deps: CampaignRunDeps; tx: ClientBase; due: Due; content: ApprovedContent };

/** The refusal code, or null when the broadcast was approved for fan-out. */
async function broadcast(run: Run, segmentVersionId: string) {
  const { deps, tx, due, content } = run;
  const owner = await ownerAccess(deps.pool, { tenantId: deps.tenantId, userId: due.owner_id });
  if (!owner || !due.approved_by) return 'OWNER_UNAVAILABLE';
  const segment = await segmentContacts(tx, owner, segmentVersionId);
  if (!segment) return 'UNKNOWN_SEGMENT_VERSION';
  const result = await createTouchpointBroadcast(tx, {
    tenantId: deps.tenantId,
    touchpointId: due.id,
    accountId: due.channel_account_id,
    subject: content.title,
    text: content.text,
    contactIds: segment.contactIds,
    segmentVersionId,
    createdBy: due.owner_id,
    approvedBy: due.approved_by,
    correlationId: randomUUID(),
  });
  return 'refused' in result ? result.refused : null;
}

/** The refusal code, or null when the publication was queued for the publish job. */
async function channelPost(run: Run, chatId: string | null) {
  const { deps, tx, due, content } = run;
  if (!chatId || !BOT_CHANNELS.includes(due.channel)) return 'CHANNEL_POST_UNSUPPORTED';
  const result = await publishForTouchpoint(tx, {
    tenantId: deps.tenantId,
    touchpointId: due.id,
    content,
    accountId: due.channel_account_id,
    chatId,
    requestedBy: due.owner_id,
  });
  return 'refused' in result ? result.refused : null;
}

async function finish(run: Run, input: { error: string | null; now: Date }) {
  const row = await setRunOutcome(run.tx, { id: run.due.id, ...input, startedAt: input.now });
  await recordSystemChange(run.tx, {
    entity: 'touchpoint',
    kind: 'updated',
    id: row.id,
    version: Number(row.version),
    payload: eventPayload(row),
    changes: { status: row.status, error: row.error },
    tenantId: run.deps.tenantId,
    actorId: 'campaign-run',
    action: PUBLISH,
  });
}

/** Hands one touchpoint over in its own transaction; false when it was taken or is not runnable. */
async function runOne(deps: CampaignRunDeps, input: { id: string; now: Date }) {
  const { tenantId } = deps;
  return transaction(deps.pool, async (tx) => {
    const due = await claim(tx, { tenantId, ...input });
    if (!due) return false;
    const contents = await approvedContents(tx, { tenantId, draftIds: [due.content_draft_id] });
    const content = contents.get(due.content_draft_id);
    if (!content) return false;
    const run = { deps, tx, due, content };
    const error = due.segment_version_id
      ? await broadcast(run, due.segment_version_id)
      : await channelPost(run, due.chat_id);
    await finish(run, { error, now: input.now });
    return true;
  });
}

/**
 * Runs one due touchpoint; false when none could run. Pages past touchpoints whose content is not
 * approved yet, so waiting ones never hold back the rest.
 */
export async function runDueTouchpoints(deps: CampaignRunDeps): Promise<boolean> {
  const now = deps.now?.() ?? new Date();
  let after: Candidate | undefined;
  for (;;) {
    const page = await candidates(deps.pool, { tenantId: deps.tenantId, now, after });
    if (page.length === 0) return false;
    const draftIds = [...new Set(page.map((row) => row.content_draft_id))];
    const contents = await approvedContents(deps.pool, { tenantId: deps.tenantId, draftIds });
    for (const candidate of page.filter((row) => contents.has(row.content_draft_id)))
      if (await runOne(deps, { id: candidate.id, now })) return true;
    if (page.length < PAGE) return false;
    after = page.at(-1);
  }
}
