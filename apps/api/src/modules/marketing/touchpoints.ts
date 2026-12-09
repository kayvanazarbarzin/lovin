// Touchpoints (ADR-008 §2, PRD MKT-002, T-320): one channel step of a campaign, scoped through its
// campaign (view to list, edit to add or change). A channel account, when given, must be the
// tenant's account of that channel; a segment version (T-322), when given, must be one the caller
// can see, of the same channel. Running a touchpoint (status moves) comes with T-324/T-325.
import type { Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import type { CampaignRow } from './campaigns.ts';
import {
  insertRow,
  json,
  merge,
  recordChange,
  updateColumns,
  type Actor,
  type Patch,
  type UpdateResult,
} from './records.ts';
import { findVersion } from './segments.ts';

export const CHANNELS = [
  'bale',
  'rubika',
  'telegram',
  'email',
  'sms',
  'instagram',
  'website',
  'manual',
] as const;

export interface TouchpointFields {
  channel: (typeof CHANNELS)[number];
  channel_account_id: string | null;
  content_draft_id: string | null;
  segment_version_id: string | null;
  scheduled_at: Date | null;
  utm: Record<string, string>;
}

export interface TouchpointRow extends TouchpointFields {
  id: string;
  campaign_id: string;
  business_unit_id: string;
  status: string;
  version: string;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `x.id, x.campaign_id, x.business_unit_id, x.channel, x.channel_account_id,
  x.content_draft_id, x.segment_version_id, x.scheduled_at, x.status, x.utm, x.version,
  x.created_at, x.updated_at`;

export async function listTouchpoints(db: Queryable, campaignId: string) {
  const { rows } = await db.query<TouchpointRow>(
    `SELECT ${COLUMNS} FROM mktg.touchpoint x WHERE x.campaign_id = $1
      ORDER BY x.scheduled_at NULLS LAST, x.created_at, x.id`,
    [campaignId],
  );
  return rows;
}

export async function findTouchpoint(
  db: Queryable,
  input: { campaignId: string; id: string; lock?: boolean },
) {
  const { rows } = await db.query<TouchpointRow>(
    `SELECT ${COLUMNS} FROM mktg.touchpoint x WHERE x.id = $1 AND x.campaign_id = $2
      ${input.lock ? 'FOR UPDATE' : ''}`,
    [input.id, input.campaignId],
  );
  return rows[0];
}

/** The tenant's account of this channel (null = none chosen). */
async function accountFits(
  db: Queryable,
  input: { tenantId: string; accountId: string | null; channel: string },
) {
  if (input.accountId === null) return true;
  const { rows } = await db.query(
    'SELECT 1 FROM chnl.account WHERE id = $1 AND tenant_id = $2 AND provider = $3',
    [input.accountId, input.tenantId, input.channel],
  );
  return rows.length === 1;
}

/** Refusal code for the row's channel account and segment version, or null when both fit. */
async function referencesFit(
  db: Queryable,
  access: Access,
  row: Pick<TouchpointFields, 'channel' | 'channel_account_id' | 'segment_version_id'>,
) {
  const account = { accountId: row.channel_account_id, channel: row.channel };
  if (!(await accountFits(db, { tenantId: access.tenantId, ...account })))
    return 'UNKNOWN_CHANNEL_ACCOUNT';
  if (row.segment_version_id === null) return null;
  const version = await findVersion(db, access, { versionId: row.segment_version_id });
  if (!version) return 'UNKNOWN_SEGMENT_VERSION';
  return version.channel === row.channel ? null : 'SEGMENT_CHANNEL_MISMATCH';
}

function columnsOf(fields: Patch<TouchpointFields>) {
  const columns: Record<string, unknown> = {};
  for (const key of [
    'channel',
    'channel_account_id',
    'content_draft_id',
    'segment_version_id',
    'scheduled_at',
  ] as const) {
    if (fields[key] !== undefined) columns[key] = fields[key];
  }
  if (fields.utm) columns['utm'] = json(fields.utm);
  return columns;
}

const eventPayload = (row: TouchpointRow) => ({
  touchpoint_id: row.id,
  campaign_id: row.campaign_id,
  business_unit_id: row.business_unit_id,
  channel: row.channel,
  segment_version_id: row.segment_version_id,
  scheduled_at: row.scheduled_at?.toISOString() ?? null,
  status: row.status,
});

export async function createTouchpoint(
  tx: ClientBase,
  actor: Actor,
  input: { campaign: CampaignRow; fields: TouchpointFields },
): Promise<{ kind: 'created'; row: TouchpointRow } | { kind: 'invalid'; code: string }> {
  const { fields } = input;
  const refusal = await referencesFit(tx, actor.access, fields);
  if (refusal) return { kind: 'invalid', code: refusal };
  const row = await insertRow<TouchpointRow>(
    tx,
    { table: 'mktg.touchpoint', returning: COLUMNS },
    {
      tenant_id: actor.access.tenantId,
      business_unit_id: input.campaign.business_unit_id,
      campaign_id: input.campaign.id,
      ...columnsOf(fields),
    },
  );
  await recordChange(tx, actor, {
    entity: 'touchpoint',
    kind: 'created',
    id: row.id,
    version: Number(row.version),
    payload: eventPayload(row),
    changes: { created: true, channel: row.channel },
  });
  return { kind: 'created', row };
}

export async function updateTouchpoint(
  tx: ClientBase,
  actor: Actor,
  input: { campaignId: string; id: string; version: number; fields: Patch<TouchpointFields> },
): Promise<UpdateResult<TouchpointRow>> {
  const current = await findTouchpoint(tx, {
    campaignId: input.campaignId,
    id: input.id,
    lock: true,
  });
  if (!current) return { kind: 'missing' };
  if (Number(current.version) !== input.version) return { kind: 'stale' };
  const refusal = await referencesFit(tx, actor.access, merge(current, input.fields));
  if (refusal) return { kind: 'invalid', code: refusal };
  const row = await updateColumns<TouchpointRow>(
    tx,
    { table: 'mktg.touchpoint', id: input.id, returning: COLUMNS },
    columnsOf(input.fields),
  );
  await recordChange(tx, actor, {
    entity: 'touchpoint',
    kind: 'updated',
    id: row.id,
    version: Number(row.version),
    payload: eventPayload(row),
    changes: { fields: Object.keys(input.fields) },
  });
  return { kind: 'updated', row };
}
