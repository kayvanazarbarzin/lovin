// Meetings list (T-574): the meetings the caller may join — in their meeting.room.join scope or
// invited by name, as GET /meetings/{id}. Upcoming = still joinable (tokens last until 30 minutes
// after the end), earliest first; past = the rest, latest first. Optionally of one lead or deal.
import type { Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendProblem } from '../../problem.ts';
import { cursorAt, decodeCursor, encodeCursor, type TimeCursor } from '../../time-cursor.ts';
import { LATE_MS } from './jitsi.ts';
import { JOIN, meetingScope } from './meetings.ts';
import type { MeetingOptions } from './options.ts';

interface SummaryRow {
  id: string;
  title: string;
  related_type: 'lead' | 'deal';
  related_id: string;
  contact_id: string | null;
  starts_at: Date;
  ends_at: Date;
  cursor_at: string;
}

interface ListInput {
  when: 'upcoming' | 'past';
  related: { type: string; id: string } | null;
  cursor: TimeCursor | null;
  limit: number;
}

/** One page in the order of `when`; `next` when there may be more. */
async function listMeetings(db: Queryable, access: Access, input: ListInput) {
  const upcoming = input.when === 'upcoming';
  const scope = meetingScope(access, JOIN, 9);
  const { rows } = await db.query<SummaryRow>(
    `SELECT m.id, m.title, m.related_type, m.related_id, m.contact_id, m.starts_at, m.ends_at,
            ${cursorAt('m.starts_at')}
       FROM meet.meeting m
      WHERE m.tenant_id = $1 AND (m.ends_at > $2) = $3
        AND ($4::text IS NULL OR (m.related_type = $4 AND m.related_id = $5::uuid))
        AND ($6::timestamptz IS NULL OR CASE WHEN $3
              THEN (m.starts_at, m.id) > ($6::timestamptz, $7::uuid)
              ELSE (m.starts_at, m.id) < ($6::timestamptz, $7::uuid) END)
        AND (${scope.text} OR EXISTS (SELECT 1 FROM meet.invitee i
              WHERE i.meeting_id = m.id AND i.user_id = $8::uuid))
      ORDER BY ${upcoming ? 'm.starts_at, m.id' : 'm.starts_at DESC, m.id DESC'}
      LIMIT ${input.limit + 1}`,
    [
      access.tenantId,
      new Date(Date.now() - LATE_MS),
      upcoming,
      input.related?.type ?? null,
      input.related?.id ?? null,
      input.cursor?.at ?? null,
      input.cursor?.id ?? null,
      access.userId ?? null,
      ...scope.values,
    ],
  );
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return { rows: page, next: rows.length > input.limit && last ? encodeCursor(last) : null };
}

const query = z
  .object({
    when: z.enum(['upcoming', 'past']).default('upcoming'),
    related_type: z.enum(['lead', 'deal']).optional(),
    related_id: z.guid().optional(),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine((value) => (value.related_type === undefined) === (value.related_id === undefined), {
    message: 'related_type and related_id go together',
    path: ['related_id'],
  });
const summary = z.object({
  id: z.guid(),
  title: z.string(),
  related_type: z.enum(['lead', 'deal']),
  related_id: z.guid(),
  contact_id: z.guid().nullable(),
  starts_at: z.iso.datetime(),
  ends_at: z.iso.datetime(),
});

const toSummary = (row: SummaryRow) => ({
  id: row.id,
  title: row.title,
  related_type: row.related_type,
  related_id: row.related_id,
  contact_id: row.contact_id,
  starts_at: row.starts_at.toISOString(),
  ends_at: row.ends_at.toISOString(),
});

export function listRoute(options: MeetingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const response = {
      200: z.object({ items: z.array(summary), next_cursor: z.string().nullable() }),
    };
    const schema = { tags: ['meetings'], querystring: query, response };
    app.get('/meetings', { config: { permission: JOIN }, schema }, async (request, reply) => {
      const { when, related_type, related_id, limit } = request.query;
      const cursor = decodeCursor(request.query.cursor);
      if (request.query.cursor && !cursor)
        return sendProblem(request, reply, { status: 400, code: 'VALIDATION_FAILED' });
      const related = related_type && related_id ? { type: related_type, id: related_id } : null;
      const access = request.access as Access;
      const page = await listMeetings(options.pool, access, { when, related, cursor, limit });
      reply.header('cache-control', 'no-store');
      return { items: page.rows.map(toSummary), next_cursor: page.next };
    });
  };
}
