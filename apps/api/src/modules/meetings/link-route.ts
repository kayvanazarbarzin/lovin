// POST /meetings/{id}/invitees/{inviteeId}/link (ADR-007 §3): a user who may create meetings over
// this one gets a join link for an invited customer. The token names the customer, opens only this
// meeting's room and expires with it. Issuing a link is audited.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit } from '../audit/index.ts';
import { hasEnded, roomToken } from './jitsi.ts';
import { CREATE, findMeeting, inviteesOf } from './meetings.ts';
import type { MeetingOptions } from './options.ts';

const LINK = 'meeting.invitee.link';
const params = z.object({ id: z.guid(), inviteeId: z.guid() });

export function customerLinkRoute(options: MeetingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags: ['meetings'], params, response: { 200: roomToken } };
    const path = '/meetings/:id/invitees/:inviteeId/link';
    app.post(path, { config: { permission: CREATE }, schema }, async (request, reply) => {
      const access = request.access as Access;
      const { id, inviteeId } = request.params;
      const meeting = await findMeeting(options.pool, access, { id, permission: CREATE });
      const invitees = meeting ? await inviteesOf(options.pool, meeting.id) : [];
      const customer = invitees.find((row) => row.id === inviteeId && row.kind === 'customer');
      if (!meeting || !customer || !access.userId)
        return sendDenied(options.audit, request, reply, { status: 404, action: LINK });
      if (hasEnded(meeting))
        return sendProblem(request, reply, { status: 409, code: 'MEETING_ENDED' });
      const participant = {
        id: customer.id,
        name: customer.display_name,
        email: customer.email,
        moderator: false,
        lobby: meeting.guest_lobby,
      };
      const token = await options.minter.mint(access.tenantId, meeting, participant);
      if (!token)
        return sendProblem(request, reply, { status: 503, code: 'MEETINGS_NOT_CONFIGURED' });
      await writeAudit(options.pool, {
        tenant_id: access.tenantId,
        actor_type: 'user',
        actor_id: access.userId,
        action: LINK,
        entity_type: 'meeting',
        entity_id: meeting.id,
        changes: { invitee_id: customer.id, expires_at: token.expires_at },
        outcome: 'success',
        correlation_id: request.id,
      });
      return token;
    });
  };
}
