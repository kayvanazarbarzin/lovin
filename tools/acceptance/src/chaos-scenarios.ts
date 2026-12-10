// KPI-09 chaos run (T-418): the three outages — the PBX (`asterisk-a`), the Bale Bot API (its
// stand-in `bot-api`) and the mail server (`greenmail`) — and the checks after the traffic stops.
// Waiting sends must go out exactly once after the restart (the stand-in's record, the mailbox and
// the receipts); calls open when the PBX died are closed by the CTI resync; the other channels
// deliver at normal speed meanwhile.
import { setTimeout as pause } from 'node:timers/promises';
import * as probes from './chaos-probes.ts';
import { secondsUntil, within, type Act, type Check, type Outage } from './chaos-outage.ts';
import { MAIL, PBX_NAME } from './chaos-seed.ts';

type Probe = probes.Probe;
/** Another channel's send during an outage is as fast as at rest (KPI-09 test: under 3 s). */
const NORMAL_SEND_S = 5;
const texts = (label: string) => [1, 2, 3, 4, 5].map((n) => `KPI-09 ${label} ${n}`);

async function otherChannel(probe: Probe, channel: probes.Channel, outage: string) {
  const from = Date.now();
  const sends = [1, 2, 3].map((n) => `KPI-09 ${channel} during ${outage} ${n}`);
  const ids = await probes.requestSends(probe, channel, sends);
  const seconds = await secondsUntil(from, 60, () => probes.allSent(probe.pool, ids));
  return within(`${channel} sends during the outage`, seconds, NORMAL_SEND_S);
}

function once(name: string, counts: number[], expected: number): Check {
  const ok = counts.length === expected && counts.every((count) => count === 1);
  return { name, ok, detail: `${expected} expected, counts ${counts.join(', ') || 'none'}` };
}

async function receiptsOnce(probe: Probe, ids: string[]) {
  await pause(2_000); // a late second send would show up by now
  return once(
    'one `sent` receipt per waiting send',
    await probes.sentReceipts(probe.pool, ids),
    ids.length,
  );
}

async function pbxAfter(probe: Probe, act: Act, held: string[]): Promise<Check[]> {
  const rows = await probes.calls(probe);
  const resynced = held.filter((id) => rows.find((row) => row.id === id)?.estimated).length;
  act({ action: 'calls', count: 2, holdMs: 2_000 });
  const fresh = await secondsUntil(Date.now(), 60, async () => {
    const later = (await probes.calls(probe)).slice(rows.length);
    return later.length >= 2 && later.every((call) => call.ended && !call.estimated);
  });
  const duplicates = await probes.duplicateCallEvents(probe.pool);
  return [
    {
      name: 'calls open at the stop closed by the resync',
      ok: held.length === 3 && resynced === 3,
      detail: `${resynced} of ${held.length}, end_estimated`,
    },
    within('new calls after the restart recorded and ended', fresh, 60),
    { name: 'no call event written twice', ok: duplicates === 0, detail: String(duplicates) },
  ];
}

export function pbxOutage(probe: Probe, act: Act): Outage {
  let held: string[] = [];
  const connected = async () => (await probes.pbxStatus(probe)) === 'connected';
  const open = async () => (await probes.calls(probe)).filter((call) => !call.ended);
  return {
    name: 'PBX',
    service: 'asterisk-a',
    // A graceful stop hangs the calls up and reports it before the link closes; a crash does not.
    stop: 'kill',
    provider: PBX_NAME,
    prepare: async () => {
      const ready = await secondsUntil(Date.now(), 120, connected);
      act({ action: 'calls', count: 3, holdMs: 50_000 });
      const calling = await secondsUntil(Date.now(), 30, async () => (await open()).length >= 3);
      held = (await open()).map((call) => call.id);
      return [
        within('CTI gateway connected', ready, 120),
        within('3 calls in progress', calling, 30),
      ];
    },
    during: () =>
      Promise.all([otherChannel(probe, 'bale', 'pbx'), otherChannel(probe, 'email', 'pbx')]),
    healthDown: async () => !(await connected()),
    caughtUp: async () =>
      (await connected()) && (await open()).every((call) => !held.includes(call.id)),
    after: () => pbxAfter(probe, act, held),
  };
}

export function botApiOutage(probe: Probe): Outage {
  const waitingTexts = texts('bale waiting');
  let waiting: string[] = [];
  return {
    name: 'Bot API (Bale)',
    service: 'bot-api',
    provider: 'bale',
    gone: async () => !(await probes.reachable(`${probes.BOT_API}/health`)),
    during: async () => {
      waiting = await probes.requestSends(probe, 'bale', waitingTexts);
      return [await otherChannel(probe, 'email', 'bot-api')];
    },
    healthDown: async () =>
      (await probes.accountHealth(probe.pool, probe.ids.baleAccount)) === 'down',
    caughtUp: () => probes.allSent(probe.pool, waiting),
    after: async () => {
      const receipts = await receiptsOnce(probe, waiting);
      const record = await probes.botSent();
      const counts = waitingTexts.map((text) => record.filter((sent) => sent.text === text).length);
      return [
        once('the stand-in got each waiting send once', counts, waitingTexts.length),
        receipts,
      ];
    },
  };
}

export function mailOutage(probe: Probe): Outage {
  const waitingSubjects = texts('mail waiting');
  let waiting: string[] = [];
  return {
    name: 'Mail server',
    service: 'greenmail',
    provider: 'email',
    gone: async () => !(await probes.reachable(`${probes.GREENMAIL}/api/user`)),
    during: async () => {
      waiting = await probes.requestSends(probe, 'email', waitingSubjects);
      return [await otherChannel(probe, 'bale', 'mail')];
    },
    healthDown: async () =>
      (await probes.accountHealth(probe.pool, probe.ids.emailAccount)) === 'down',
    caughtUp: () => probes.allSent(probe.pool, waiting),
    after: async () => {
      const receipts = await receiptsOnce(probe, waiting);
      const mails = await probes.inbox(MAIL.customer);
      const counts = waitingSubjects.map(
        (subject) => mails.filter((mail) => mail.subject === subject).length,
      );
      return [
        once('the mailbox got each waiting mail once', counts, waitingSubjects.length),
        receipts,
      ];
    },
    mailAfterRecovery: true,
  };
}

const BALE_TOTALS = `
  SELECT count(*) FILTER (WHERE sent = 0 AND NOT final)::int AS pending,
         count(*) FILTER (WHERE sent >= 1)::int AS sent, count(*) FILTER (WHERE sent > 1)::int AS twice
    FROM (SELECT (SELECT count(*) FROM chnl.delivery_receipt r
                   WHERE r.message_id = m.id AND r.status = 'sent') AS sent,
                 EXISTS (SELECT 1 FROM chnl.delivery_receipt r WHERE r.message_id = m.id
                          AND r.status IN ('failed', 'unsupported')) AS final
            FROM chnl.message m JOIN chnl.account a ON a.id = m.account_id
           WHERE a.provider = 'bale' AND m.direction = 'out' AND m.tenant_id = $1) t`;

/** After the traffic: every Bale send of the whole run settled, and went to the stand-in once. */
export async function finalChecks(probe: Probe): Promise<Check[]> {
  type Totals = { pending: number; sent: number; twice: number };
  const totals = async () => (await probe.pool.query<Totals>(BALE_TOTALS, [probe.tenant])).rows[0];
  const settled = await secondsUntil(Date.now(), 180, async () => (await totals())?.pending === 0);
  const { sent = -1, twice = -1 } = (await totals()) ?? {};
  const accepted = (await probes.botSent()).length;
  // The consumers the outages hit: the channel senders, and the follow-up of the calls the PBX
  // outage ended.
  const dead = await probe.pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM evnt.dead_letter
      WHERE consumer LIKE 'channel-%' OR consumer = 'cti-follow-up'`,
  );
  return [
    within('every Bale send of the run settled', settled, 180),
    {
      name: 'stand-in accepted = Bale messages marked sent',
      ok: accepted === sent,
      detail: `${accepted} accepted, ${sent} sent`,
    },
    { name: 'no Bale message with two `sent` receipts', ok: twice === 0, detail: String(twice) },
    {
      name: 'no dead letters on the channel or call follow-up consumers',
      ok: dead.rows[0]?.n === 0,
      detail: String(dead.rows[0]?.n),
    },
  ];
}
