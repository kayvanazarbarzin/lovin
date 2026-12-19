// Meetings API (E17.F1, T-124, ADR-007): create from a lead/deal, read, mint a room token for the
// caller, and a join link for an invited customer. Out of scope = 404 + audit (sendDenied).
import type { Access } from '@lavin/authz';
import { recordIdOf, type CrmRepository } from '@lavin/crm-adapter';
import { normalizePersian } from '@lavin/i18n';
import { isFeatureEnabled, readRoomPolicy } from '@lavin/settings';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { hasEnded, roomToken } from './jitsi.ts';
import { customerLinkRoute } from './link-route.ts';
import { listRoute } from './list-route.ts';
import type { MeetingOptions } from './options.ts';
import {
  CREATE,
  createMeeting,
  findMeeting,
  inviteesOf,
  JOIN,
  meetingType,
  moderates,
  RECORD,
  RECORDING_FEATURE,
  type MeetingRow,
} from './meetings.ts';

const name = z.string().trim().min(1).max(200).transform(normalizePersian);
const invitee = z.union([
  z.strictObject({ user_id: z.guid(), moderator: z.boolean().default(false) }),
  z.strictObject({ name, email: z.email().max(200).optional() }),
]);
const createBody = z
  .strictObject({
    title: name,
    related_type: z.enum(['lead', 'deal']),
    related_id: z.guid(),
    starts_at: z.iso.datetime({ offset: true }),
    ends_at: z.iso.datetime({ offset: true }),
    invitees: z.array(invitee).max(50).default([]),
  })
  .refine((body) => Date.parse(body.ends_at) > Date.parse(body.starts_at), {
    message: 'ends_at must be after starts_at',
    path: ['ends_at'],
  })
  .refine((body) => Date.parse(body.ends_at) - Date.parse(body.starts_at) <= 86_400_000, {
    message: 'a meeting lasts at most 24 hours',
    path: ['ends_at'],
  });
const meetingView = z.object({
  id: z.guid(),
  title: z.string(),
  related_type: z.enum(['lead', 'deal']),
  related_id: z.guid(),
  contact_id: z.guid().nullable(),
  starts_at: z.iso.datetime(),
  ends_at: z.iso.datetime(),
  guest_lobby: z.boolean(),
  invitees: z.array(
    z.object({
      id: z.guid(),
      kind: z.enum(['user', 'customer']),
      user_id: z.guid().nullable(),
      display_name: z.string(),
      moderator: z.boolean(),
    }),
  ),
});
const idParams = z.object({ id: z.guid() });

async function toView(pool: Pool, meeting: MeetingRow) {
  const invitees = await inviteesOf(pool, meeting.id);
  return {
    id: meeting.id,
    title: meeting.title,
    related_type: meeting.related_type,
    related_id: meeting.related_id,
    contact_id: meeting.contact_id,
    starts_at: meeting.starts_at.toISOString(),
    ends_at: meeting.ends_at.toISOString(),
    guest_lobby: meeting.guest_lobby,
    invitees: invitees.map(({ id, kind, user_id, display_name, moderator }) => ({
      id,
      kind,
      user_id,
      display_name,
      moderator,
    })),
  };
}

/** The lead/deal in the caller's CRM view scope, with the deal's contact (Lavin id). */
async function relatedRecord(
  crm: CrmRepository,
  access: Access,
  related: { type: string; id: string },
) {
  const recordId = recordIdOf(access.tenantId, related.type, related.id);
  const record = recordId ? await crm.get(access, related.type as 'deal', recordId) : null;
  if (!record) return null;
  const contact = z.guid().safeParse(record.fields['contact_id']);
  return { record, contactId: contact.success ? contact.data : null };
}

type Request = FastifyRequest<{ Params: { id: string } }>;

/** A moderator with meeting.room.record over this meeting, while the tenant records meetings. */
async function mayRecord(options: MeetingOptions, access: Access, meeting: MeetingRow) {
  if (!(await isFeatureEnabled(options.pool, access.tenantId, RECORDING_FEATURE))) return false;
  const input = { id: meeting.id, permission: RECORD } as const;
  return (await findMeeting(options.pool, access, input)) !== undefined;
}

async function issueOwnToken(options: MeetingOptions, request: Request, reply: FastifyReply) {
  const access = request.access as Access;
  const userId = access.userId;
  const meeting = userId
    ? await findMeeting(options.pool, access, { id: request.params.id, permission: JOIN })
    : undefined;
  if (!meeting || !userId)
    return sendDenied(options.audit, request, reply, { status: 404, action: JOIN });
  if (hasEnded(meeting)) return sendProblem(request, reply, { status: 409, code: 'MEETING_ENDED' });
  const { rows } = await options.pool.query<{ display_name: string; email: string | null }>(
    'SELECT display_name, email FROM orgs.user_profile WHERE id = $1',
    [userId],
  );
  const profile = rows[0];
  const moderator = moderates(meeting, await inviteesOf(options.pool, meeting.id), userId);
  const participant = {
    id: userId,
    name: profile?.display_name ?? userId,
    email: profile?.email,
    moderator,
    recording: moderator && (await mayRecord(options, access, meeting)),
  };
  const token = await options.minter.mint(access.tenantId, meeting, participant);
  if (!token) return sendProblem(request, reply, { status: 503, code: 'MEETINGS_NOT_CONFIGURED' });
  return token;
}

type CreateBody = z.infer<typeof createBody>;

/** T-526 rules apply only while this flag is on; off keeps the T-124 behaviour (PRD §4). */
const ROOM_POLICY_FEATURE = 'feature.meetings.room_policy' as const;

/** T-526: the new meeting's lobby and moderator rules, or the policy's limit when it lasts too long. */
type PolicyCheck =
  | { ok: true; guestLobby: boolean; moderators: boolean }
  | { ok: false; type: string; limit: number };

const withoutModerator = (invitee: CreateBody['invitees'][number]) =>
  'user_id' in invitee ? { ...invitee, moderator: false } : invitee;

async function roomPolicyOf(
  options: MeetingOptions,
  tenantId: string,
  body: CreateBody,
): Promise<PolicyCheck> {
  if (!(await isFeatureEnabled(options.pool, tenantId, ROOM_POLICY_FEATURE)))
    return { ok: true, guestLobby: false, moderators: false };
  const policy = await readRoomPolicy(options.pool, tenantId);
  const type = meetingType(body.invitees);
  const limit = policy.maxMinutes[type];
  if (Date.parse(body.ends_at) - Date.parse(body.starts_at) > limit * 60_000)
    return { ok: false, type, limit };
  return { ok: true, guestLobby: type === 'customer' && policy.guestLobby, moderators: true };
}

function tooLong(
  request: FastifyRequest,
  reply: FastifyReply,
  policy: { type: string; limit: number },
) {
  const detail = `a ${policy.type} meeting lasts at most ${policy.limit} minutes`;
  const errors = [{ path: '/ends_at', message: detail }];
  return sendProblem(request, reply, { status: 422, code: 'MEETING_TOO_LONG', detail, errors });
}

function createRoute(options: MeetingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags: ['meetings'], body: createBody, response: { 201: meetingView } };
    app.post('/meetings', { config: { permission: CREATE }, schema }, async (request, reply) => {
      const access = request.access as Access;
      const actorId = access.userId;
      const { body } = request;
      const related = await relatedRecord(options.crm, access, {
        type: body.related_type,
        id: body.related_id,
      });
      if (!related || !actorId)
        return sendDenied(options.audit, request, reply, { status: 404, action: CREATE });
      const policy = await roomPolicyOf(options, access.tenantId, body);
      if (!policy.ok) return tooLong(request, reply, policy);
      const creator = { access, actorId, correlationId: request.id };
      const meeting = await transaction(options.pool, (tx) =>
        createMeeting(tx, creator, {
          title: body.title,
          relatedType: body.related_type,
          relatedId: body.related_id,
          contactId: body.related_type === 'deal' ? related.contactId : null,
          teamId: related.record.teamId,
          businessUnitId: related.record.businessUnitId,
          startsAt: body.starts_at,
          endsAt: body.ends_at,
          invitees: policy.moderators ? body.invitees : body.invitees.map(withoutModerator),
          guestLobby: policy.guestLobby,
        }),
      );
      if (!meeting) return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_INVITEE' });
      return reply.code(201).send(await toView(options.pool, meeting));
    });
  };
}

function readRoutes(options: MeetingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: JOIN } as const;
    const read = { tags: ['meetings'], params: idParams, response: { 200: meetingView } };
    app.get('/meetings/:id', { config, schema: read }, async (request, reply) => {
      const access = request.access as Access;
      const meeting = await findMeeting(options.pool, access, {
        id: request.params.id,
        permission: JOIN,
      });
      if (!meeting) return sendDenied(options.audit, request, reply, { status: 404, action: JOIN });
      return toView(options.pool, meeting);
    });
    const token = { tags: ['meetings'], params: idParams, response: { 200: roomToken } };
    app.post('/meetings/:id/token', { config, schema: token }, (request, reply) =>
      issueOwnToken(options, request, reply),
    );
  };
}

export function meetingRoutes(options: MeetingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(createRoute(options));
    await app.register(readRoutes(options));
    await app.register(listRoute(options));
    await app.register(customerLinkRoute(options));
  };
}
