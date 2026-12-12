// What may hold a nurture send back (T-515, MKT-011), in order: the contact's preferred channel
// picks among the step's channels (the newest granted marketing consent marked preferred); quiet
// hours in the tenant's zone move the send to their end; the program's hourly limit moves it ten
// minutes on; the tenant's frequency cap — counted per contact and channel over broadcasts and
// nurture messages, judged under the same tenant lock as broadcast fan-outs — moves it an hour on;
// consent decides as in T-514 (withdrawn: unsubscribed; none or no address: skipped); a program
// topic the contact's consent does not cover skips the step.
import { readBroadcastCap, readQuietHours, type QuietHours } from '@lavin/settings';
import type { ClientBase } from 'pg';
import { audienceQuery } from '../broadcasts/index.ts';
import type { Context } from './nurture-context.ts';
import { after, type Step } from './nurture-steps.ts';

export type Gate =
  | { kind: 'later'; at: Date }
  | { kind: 'skip'; reason: string }
  | { kind: 'unsubscribed' }
  | { kind: 'send'; channel: string; accountId: string; address: string };

type Send = Step & { type: 'send' };

/** The local minute of the day of `at` in `timeZone`. */
const minuteOf = (at: Date, timeZone: string) => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value ?? 0);
  return part('hour') * 60 + part('minute');
};
const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/** The end of the quiet hours `at` falls in, or null outside them. */
export function quietUntil(at: Date, quiet: QuietHours, timeZone: string) {
  const now = minuteOf(at, timeZone);
  const start = minutes(quiet.start);
  const end = minutes(quiet.end);
  const inside = start < end ? now >= start && now < end : now >= start || now < end;
  if (!inside) return null;
  const wait = (end - now + 1440) % 1440;
  const base = new Date(at.getTime() - (at.getTime() % 60_000));
  return new Date(base.getTime() + wait * 60_000);
}

async function preferredChannel(context: Context, options: string[]) {
  const { rows } = await context.tx.query<{ channel: string }>(
    `SELECT channel FROM cust.consent
      WHERE tenant_id = $1 AND crm_contact_id = $2 AND purpose = 'marketing' AND granted
        AND preferred AND channel = ANY ($3::text[])
      ORDER BY recorded_at DESC, id DESC LIMIT 1`,
    [context.row.tenant_id, context.row.crm_contact_id, options],
  );
  return rows[0]?.channel;
}

async function timeGate(context: Context, programLimit: number | null) {
  const { tx, row, now } = context;
  const zone = await tx.query<{ timezone: string }>(
    'SELECT timezone FROM orgs.tenant WHERE id = $1',
    [row.tenant_id],
  );
  const quiet = await readQuietHours(tx, row.tenant_id);
  const until = quiet ? quietUntil(now, quiet, zone.rows[0]?.timezone ?? 'Asia/Tehran') : null;
  if (until) return until;
  if (!programLimit) return null;
  const { rows } = await tx.query<{ sent: number }>(
    `SELECT count(*)::int AS sent FROM mktg.nurture_step_log l
       JOIN mktg.nurture_enrollment e ON e.id = l.enrollment_id
      WHERE e.program_id = $1 AND l.outcome = 'sent' AND l.created_at > $2::timestamptz - interval '1 hour'`,
    [row.program_id, now],
  );
  return (rows[0]?.sent ?? 0) >= programLimit ? new Date(now.getTime() + 10 * 60_000) : null;
}

async function judge(tx: ClientBase, context: Context, channel: string) {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `chnl.broadcast:${context.row.tenant_id}`,
  ]);
  const audience = audienceQuery({
    tenantId: context.row.tenant_id,
    channel,
    cap: await readBroadcastCap(tx, context.row.tenant_id),
    candidates: (first) => ({
      text: `SELECT $${first}::text AS contact_id`,
      values: [context.row.crm_contact_id],
    }),
  });
  const { rows } = await tx.query<{ address: string | null; reason: string | null }>(
    audience.text,
    audience.values,
  );
  return rows[0] ?? { address: null, reason: 'no_address' };
}

async function topicCovered(context: Context, channel: string, topic: string | null) {
  if (!topic) return true;
  const { rows } = await context.tx.query<{ topics: string[] | null }>(
    `SELECT topics FROM cust.consent WHERE tenant_id = $1 AND crm_contact_id = $2
        AND purpose = 'marketing' AND channel = $3 ORDER BY recorded_at DESC, id DESC LIMIT 1`,
    [context.row.tenant_id, context.row.crm_contact_id, channel],
  );
  const topics = rows[0]?.topics;
  return !topics || topics.includes(topic);
}

export async function sendGate(
  context: Context,
  step: Send,
  program: { topic: string | null; maxPerHour: number | null },
): Promise<Gate> {
  const options = [
    { channel: step.channel, account_id: step.account_id },
    ...(step.alternatives ?? []),
  ];
  const preferred = await preferredChannel(
    context,
    options.map((item) => item.channel),
  );
  const chosen =
    options.find((item) => item.channel === preferred) ?? (options[0] as (typeof options)[number]);
  const at = await timeGate(context, program.maxPerHour);
  if (at) return { kind: 'later', at };
  const { address, reason } = await judge(context.tx, context, chosen.channel);
  if (reason === 'frequency_cap') return { kind: 'later', at: after(context.now, 1) };
  if (reason === 'opted_out') return { kind: 'unsubscribed' };
  if (reason || !address) return { kind: 'skip', reason: reason ?? 'no_address' };
  if (!(await topicCovered(context, chosen.channel, program.topic)))
    return { kind: 'skip', reason: 'topic_opt_out' };
  return { kind: 'send', channel: chosen.channel, accountId: chosen.account_id, address };
}
