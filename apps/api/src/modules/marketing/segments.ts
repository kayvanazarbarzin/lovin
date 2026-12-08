// Saved segments (PRD MKT-003, T-322): a business unit's audience rules with immutable numbered
// versions; a rule or channel change adds a version, a name or team change does not. Scope columns
// are business unit, team and owner (as campaigns). Reading and preview need
// `marketing.campaign.view` (campaigns target segments; analysts preview them), changes need
// `marketing.segment.manage`. Hidden rows are "not found".
import { scopeFilter, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import {
  insertRow,
  json,
  merge,
  recordChange,
  rowAllowed,
  teamFits,
  updateColumns,
  VIEW,
  type Actor,
  type Patch,
  type UpdateResult,
} from './records.ts';
import { definitionSchema, type SegmentChannel, type SegmentDefinition } from './segment-rules.ts';

export const MANAGE = 'marketing.segment.manage';

export interface SegmentFields {
  name: string;
  team_id: string | null;
  channel: SegmentChannel;
  definition: SegmentDefinition;
}

export interface SegmentRow extends SegmentFields {
  id: string;
  business_unit_id: string;
  owner_id: string;
  current_version: number;
  version_id: string;
  version: string;
  created_at: Date;
  updated_at: Date;
}

export interface VersionRow {
  id: string;
  segment_id: string;
  number: number;
  channel: SegmentChannel;
  definition: SegmentDefinition;
  created_by: string;
  created_at: Date;
}

const COLUMNS = `s.id, s.business_unit_id, s.team_id, s.owner_id, s.name, s.current_version,
  s.version, s.created_at, s.updated_at, v.id AS version_id, v.channel, v.definition`;
const FROM = `mktg.segment s
  JOIN mktg.segment_version v ON v.segment_id = s.id AND v.number = s.current_version`;
const VERSION_COLUMNS = `v.id, v.segment_id, v.number, v.channel, v.definition, v.created_by,
  v.created_at`;

const segmentScope = (access: Access, permission: string, firstParameter: number) =>
  scopeFilter(access, permission, {
    columns: {
      tenant: 's.tenant_id',
      businessUnit: 's.business_unit_id',
      team: 's.team_id',
      owner: 's.owner_id',
    },
    firstParameter,
  });

/** Stored rules were validated on the way in; parsing them again types them. */
const parsed = <Row extends { definition: unknown }>(row: Row) => ({
  ...row,
  definition: definitionSchema.parse(row.definition),
});

export async function listSegments(db: Queryable, access: Access, permission: string) {
  const scope = segmentScope(access, permission, 1);
  const { rows } = await db.query<SegmentRow>(
    `SELECT ${COLUMNS} FROM ${FROM} WHERE ${scope.text} ORDER BY s.updated_at DESC, s.id LIMIT 500`,
    scope.values,
  );
  return rows.map(parsed);
}

export async function findSegment(
  db: Queryable,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const scope = segmentScope(access, input.permission, 2);
  const { rows } = await db.query<SegmentRow>(
    `SELECT ${COLUMNS} FROM ${FROM} WHERE s.id = $1 AND ${scope.text}
      ${input.lock ? 'FOR UPDATE OF s' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0] && parsed(rows[0]);
}

/** Versions of a segment the caller already found, newest first. */
export async function listVersions(db: Queryable, segmentId: string) {
  const { rows } = await db.query<VersionRow>(
    `SELECT ${VERSION_COLUMNS} FROM mktg.segment_version v WHERE v.segment_id = $1
      ORDER BY v.number DESC`,
    [segmentId],
  );
  return rows.map(parsed);
}

/** A version by id or by (segment, number), if its segment is in the caller's view scope. */
export async function findVersion(
  db: Queryable,
  access: Access,
  input: { versionId: string } | { segmentId: string; number: number },
) {
  const byId = 'versionId' in input;
  const keys = byId ? [input.versionId] : [input.segmentId, input.number];
  const where = byId ? 'v.id = $1' : 'v.segment_id = $1 AND v.number = $2';
  const scope = segmentScope(access, VIEW, keys.length + 1);
  const { rows } = await db.query<VersionRow>(
    `SELECT ${VERSION_COLUMNS} FROM mktg.segment_version v
       JOIN mktg.segment s ON s.id = v.segment_id WHERE ${where} AND ${scope.text}`,
    [...keys, ...scope.values],
  );
  return rows[0] && parsed(rows[0]);
}

async function insertVersion(
  tx: ClientBase,
  actor: Actor,
  input: { segmentId: string; number: number; channel: string; definition: SegmentDefinition },
) {
  await tx.query(
    `INSERT INTO mktg.segment_version (tenant_id, segment_id, number, channel, definition, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      actor.access.tenantId,
      input.segmentId,
      input.number,
      input.channel,
      json(input.definition),
      actor.actorId,
    ],
  );
}

/** The row after a change, read without the caller's scope (the change itself was checked). */
async function segmentById(tx: ClientBase, id: string) {
  const { rows } = await tx.query<SegmentRow>(`SELECT ${COLUMNS} FROM ${FROM} WHERE s.id = $1`, [
    id,
  ]);
  const row = rows[0];
  if (!row) throw new Error('segment not found after change');
  return parsed(row);
}

const eventPayload = (row: SegmentRow) => ({
  segment_id: row.id,
  business_unit_id: row.business_unit_id,
  team_id: row.team_id,
  owner_id: row.owner_id,
  name: row.name,
  current_version: row.current_version,
  segment_version_id: row.version_id,
  channel: row.channel,
});

async function record(tx: ClientBase, actor: Actor, input: { row: SegmentRow; created: boolean }) {
  const { row } = input;
  await recordChange(tx, actor, {
    entity: 'segment',
    action: MANAGE,
    kind: input.created ? 'created' : 'updated',
    id: row.id,
    version: Number(row.version),
    payload: eventPayload(row),
    changes: { name: row.name, current_version: row.current_version },
  });
}

/** Refusal for a row with these scope columns, or null when it may be written. */
async function checkScope(
  tx: ClientBase,
  actor: Actor,
  row: { business_unit_id: string; team_id: string | null; owner_id: string },
) {
  const unitId = row.business_unit_id;
  if (!(await teamFits(tx, { teamId: row.team_id, unitId })))
    return { kind: 'invalid', code: 'UNKNOWN_TEAM' } as const;
  const scope = { businessUnitId: unitId, teamId: row.team_id, ownerId: row.owner_id };
  if (!(await rowAllowed(tx, actor.access, { permission: MANAGE, ...scope })))
    return { kind: 'denied' } as const;
  return null;
}

export async function createSegment(
  tx: ClientBase,
  actor: Actor,
  input: { businessUnitId: string; fields: SegmentFields },
) {
  const { fields } = input;
  const columns = {
    business_unit_id: input.businessUnitId,
    team_id: fields.team_id,
    owner_id: actor.actorId,
  };
  const unit = await tx.query('SELECT 1 FROM orgs.business_unit WHERE id = $1 AND tenant_id = $2', [
    input.businessUnitId,
    actor.access.tenantId,
  ]);
  if (unit.rowCount !== 1) return { kind: 'invalid', code: 'UNKNOWN_BUSINESS_UNIT' } as const;
  const refusal = await checkScope(tx, actor, columns);
  if (refusal) return refusal;
  const { id } = await insertRow<{ id: string }>(
    tx,
    { table: 'mktg.segment', returning: 'x.id' },
    { tenant_id: actor.access.tenantId, ...columns, name: fields.name },
  );
  const { channel, definition } = fields;
  await insertVersion(tx, actor, { segmentId: id, number: 1, channel, definition });
  const row = await segmentById(tx, id);
  await record(tx, actor, { row, created: true });
  return { kind: 'created', row } as const;
}

export async function updateSegment(
  tx: ClientBase,
  actor: Actor,
  input: { id: string; version: number; fields: Patch<SegmentFields> },
): Promise<UpdateResult<SegmentRow>> {
  const current = await findSegment(tx, actor.access, {
    id: input.id,
    permission: MANAGE,
    lock: true,
  });
  if (!current) return { kind: 'missing' };
  if (Number(current.version) !== input.version) return { kind: 'stale' };
  const merged = merge(current, input.fields);
  const refusal = await checkScope(tx, actor, merged);
  if (refusal) return refusal;
  const columns: Record<string, unknown> = { name: merged.name, team_id: merged.team_id };
  if (input.fields.channel !== undefined || input.fields.definition !== undefined) {
    const number = current.current_version + 1;
    const { channel, definition } = merged;
    await insertVersion(tx, actor, { segmentId: current.id, number, channel, definition });
    columns['current_version'] = number;
  }
  await updateColumns(tx, { table: 'mktg.segment', id: current.id, returning: 'x.id' }, columns);
  const row = await segmentById(tx, current.id);
  await record(tx, actor, { row, created: false });
  return { kind: 'updated', row };
}
