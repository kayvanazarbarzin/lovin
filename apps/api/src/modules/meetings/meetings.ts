// Meetings (E17.F1, ADR-007): rows in meet.meeting / meet.invitee. A meeting is reachable for a
// permission when its team / business unit / creator is in the caller's scope for that permission;
// for `meeting.room.join` an invited user reaches it too. Everything else is "not found".
import { randomBytes } from 'node:crypto';
import { scopeFilter, type Access } from '@lavin/authz';
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export const JOIN = 'meeting.room.join';
export const CREATE = 'meeting.room.create';
export const RECORD = 'meeting.room.record';
export const RECORDING_VIEW = 'meeting.recording.view';
type MeetingPermission = typeof JOIN | typeof CREATE | typeof RECORD | typeof RECORDING_VIEW;
/** T-543: starting, listing and serving recordings only while this flag is on (PRD §4). */
export const RECORDING_FEATURE = 'feature.meetings.recording' as const;

/** The meeting rows (alias `m`) in the caller's scope for `permission`. */
export const meetingScope = (access: Access, permission: MeetingPermission, first: number) =>
  scopeFilter(access, permission, {
    columns: {
      tenant: 'm.tenant_id',
      businessUnit: 'm.business_unit_id',
      team: 'm.team_id',
      assignee: 'm.created_by',
      owner: 'm.created_by',
    },
    firstParameter: first,
  });

export interface MeetingRow {
  id: string;
  room_name: string;
  title: string;
  related_type: 'lead' | 'deal';
  related_id: string;
  contact_id: string | null;
  team_id: string | null;
  business_unit_id: string | null;
  created_by: string;
  starts_at: Date;
  ends_at: Date;
  /** Invited customers wait in the Jitsi lobby (T-526, the policy at creation). */
  guest_lobby: boolean;
}

export interface InviteeRow {
  id: string;
  kind: 'user' | 'customer';
  user_id: string | null;
  display_name: string;
  email: string | null;
  moderator: boolean;
}

export type InviteeInput =
  | { user_id: string; moderator?: boolean | undefined }
  | { name: string; email?: string | undefined };

/** T-526: a meeting with an invited customer is a customer meeting, else an internal one. */
export const meetingType = (invitees: InviteeInput[]) =>
  invitees.some((invitee) => 'name' in invitee) ? 'customer' : 'internal';

/** The organiser and the invitees chosen as moderators moderate the room. */
export const moderates = (meeting: MeetingRow, invitees: InviteeRow[], userId: string) =>
  meeting.created_by === userId ||
  invitees.some((invitee) => invitee.user_id === userId && invitee.moderator);

export interface NewMeeting {
  title: string;
  relatedType: 'lead' | 'deal';
  relatedId: string;
  contactId: string | null;
  teamId: string | null;
  businessUnitId: string | null;
  startsAt: string;
  endsAt: string;
  invitees: InviteeInput[];
  guestLobby: boolean;
}

const COLUMNS = `m.id, m.room_name, m.title, m.related_type, m.related_id, m.contact_id, m.team_id,
  m.business_unit_id, m.created_by, m.starts_at, m.ends_at, m.guest_lobby`;

/** The meeting when it is in the caller's scope for `permission` (or they are invited, for join). */
export async function findMeeting(
  db: Queryable,
  access: Access,
  input: { id: string; permission: MeetingPermission },
): Promise<MeetingRow | undefined> {
  const scope = meetingScope(access, input.permission, 4);
  // Invitations count for join only: for other permissions $3 is null and matches nobody.
  const invitedUser = input.permission === JOIN ? (access.userId ?? null) : null;
  const { rows } = await db.query<MeetingRow>(
    `SELECT ${COLUMNS} FROM meet.meeting m
      WHERE m.id = $1 AND m.tenant_id = $2 AND (${scope.text}
        OR EXISTS (SELECT 1 FROM meet.invitee i WHERE i.meeting_id = m.id AND i.user_id = $3::uuid))`,
    [input.id, access.tenantId, invitedUser, ...scope.values],
  );
  return rows[0];
}

export async function inviteesOf(db: Queryable, meetingId: string) {
  const { rows } = await db.query<InviteeRow>(
    `SELECT id, kind, user_id, display_name, email, moderator FROM meet.invitee
      WHERE meeting_id = $1 ORDER BY created_at, id`,
    [meetingId],
  );
  return rows;
}

/** Active profiles of the tenant among `ids`, with their display data. */
async function profiles(tx: ClientBase, tenantId: string, ids: string[]) {
  const { rows } = await tx.query<{ id: string; display_name: string; email: string | null }>(
    `SELECT id, display_name, email FROM orgs.user_profile
      WHERE tenant_id = $1 AND status = 'active' AND id = ANY($2)`,
    [tenantId, ids],
  );
  return new Map(rows.map((row) => [row.id, row]));
}

type Profiles = Awaited<ReturnType<typeof profiles>>;

const userIdsOf = (invitees: InviteeInput[]) =>
  invitees.flatMap((invitee) => ('user_id' in invitee ? [invitee.user_id] : []));

async function insertInvitees(
  tx: ClientBase,
  meeting: { tenantId: string; id: string },
  input: { invitees: InviteeInput[]; known: Profiles },
) {
  for (const invitee of input.invitees) {
    const user = 'user_id' in invitee ? input.known.get(invitee.user_id) : undefined;
    const customer = 'name' in invitee ? invitee : undefined;
    await tx.query(
      `INSERT INTO meet.invitee (tenant_id, meeting_id, kind, user_id, display_name, email, moderator)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (meeting_id, user_id) DO NOTHING`,
      [
        meeting.tenantId,
        meeting.id,
        user ? 'user' : 'customer',
        user?.id ?? null,
        user?.display_name ?? customer?.name ?? '',
        user ? user.email : (customer?.email ?? null),
        'user_id' in invitee ? (invitee.moderator ?? false) : false,
      ],
    );
  }
}

export interface Creator {
  access: Access;
  actorId: string;
  correlationId: string;
}

async function insertMeeting(tx: ClientBase, creator: Creator, input: NewMeeting) {
  const { rows } = await tx.query<MeetingRow>(
    `INSERT INTO meet.meeting AS m (tenant_id, room_name, title, related_type, related_id, contact_id,
       team_id, business_unit_id, created_by, starts_at, ends_at, guest_lobby)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING ${COLUMNS}`,
    [
      creator.access.tenantId,
      randomBytes(16).toString('hex'),
      input.title,
      input.relatedType,
      input.relatedId,
      input.contactId,
      input.teamId,
      input.businessUnitId,
      creator.actorId,
      input.startsAt,
      input.endsAt,
      input.guestLobby,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error('meeting not created');
  return row;
}

function created(creator: Creator, meeting: MeetingRow) {
  return createEvent({
    tenant_id: creator.access.tenantId,
    event_type: 'meeting.created.v1',
    schema_version: 1,
    aggregate_type: 'meeting',
    aggregate_id: meeting.id,
    aggregate_version: 1,
    correlation_id: creator.correlationId,
    actor: { type: 'user', id: creator.actorId },
    payload: {
      meeting_id: meeting.id,
      related_type: meeting.related_type,
      related_id: meeting.related_id,
      contact_id: meeting.contact_id,
      starts_at: meeting.starts_at.toISOString(),
      ends_at: meeting.ends_at.toISOString(),
    },
  });
}

/** Meeting, invitees, audit row and `meeting.created.v1` in one transaction; null = unknown user. */
export async function createMeeting(tx: ClientBase, creator: Creator, input: NewMeeting) {
  const userIds = userIdsOf(input.invitees);
  const known = await profiles(tx, creator.access.tenantId, userIds);
  if (known.size !== new Set(userIds).size) return null;
  const meeting = await insertMeeting(tx, creator, input);
  const scope = { tenantId: creator.access.tenantId, id: meeting.id };
  await insertInvitees(tx, scope, { invitees: input.invitees, known });
  await writeAudit(tx, {
    tenant_id: creator.access.tenantId,
    actor_type: 'user',
    actor_id: creator.actorId,
    action: CREATE,
    entity_type: 'meeting',
    entity_id: meeting.id,
    changes: { related_type: input.relatedType, related_id: input.relatedId },
    outcome: 'success',
    correlation_id: creator.correlationId,
  });
  await writeOutbox(tx, created(creator, meeting));
  return meeting;
}
