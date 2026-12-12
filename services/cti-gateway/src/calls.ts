// AMI events → call facts (ADR-005 §CTI 2, 4). A call is `(pbx connection, linkedid)`; every
// channel (`uniqueid`) is a leg; DialBegin/End name and close agent legs, so a transfer between
// extensions is one more leg of the same call. BridgeLeave adds nothing (Hangup/DialEnd close
// legs). `Cdr` is not used: AMI never replays it, so it cannot repair an outage (see T-214 notes).
// Pure: no I/O, so ordering and duplicates are handled by the store.
import type { AmiMessage } from './ami-protocol.ts';

export interface ChannelSnapshot {
  uniqueid: string;
  linkedid: string;
  channel: string;
  callerNumber: string | null;
  exten: string | null;
  context: string | null;
  up: boolean;
  at: Date;
}

/** Outcome of one dialed leg (Asterisk `DialStatus`). */
export type LegDisposition = 'answered' | 'missed' | 'busy' | 'failed';

export type CallEvent =
  | { kind: 'channel'; channel: ChannelSnapshot }
  | { kind: 'answered'; uniqueid: string; linkedid: string; at: Date }
  | { kind: 'hangup'; uniqueid: string; linkedid: string; at: Date }
  /** A leg dialed to an extension (`uniqueid` = the dialed channel). */
  | { kind: 'dial'; uniqueid: string; linkedid: string; extension: string | null; at: Date }
  | { kind: 'dialEnd'; uniqueid: string; linkedid: string; disposition: LegDisposition; at: Date }
  /** The leg joined a bridge: it is talking (covers transfers that do not dial). */
  | { kind: 'bridged'; uniqueid: string; linkedid: string; at: Date }
  /** The caller entered a queue (`QueueCallerJoin`); the complaint flag of T-217 reads it. */
  | { kind: 'queued'; linkedid: string; queue: string }
  /** CEL `LINKEDID_END`: the last channel of the call is gone (exact end, also after transfers). */
  | { kind: 'callEnd'; linkedid: string; at: Date }
  /** The post-call survey IVR's answer (T-521): dialplan `UserEvent(LavinSurvey,Score: <1–5>)`. */
  | { kind: 'survey'; linkedid: string; score: number; at: Date };

/** Iranian numbers to E.164 (`0912…` → `+98912…`, `0098…` → `+98…`); anything else is null. */
export function e164(raw: string | undefined, countryCode = '98'): string | null {
  const number = (raw ?? '').replace(/[\s()-]/g, '');
  if (/^\+\d{8,15}$/.test(number)) return number;
  if (/^00\d{8,15}$/.test(number)) return '+' + number.slice(2);
  if (/^0\d{9,11}$/.test(number)) return `+${countryCode}${number.slice(1)}`;
  return null;
}

function instant(message: AmiMessage, now: Date): Date {
  const seconds = Number(message['Timestamp']);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : now;
}

export function channelOf(message: AmiMessage, now = new Date()): ChannelSnapshot | null {
  const uniqueid = message['Uniqueid'];
  const linkedid = message['Linkedid'];
  if (!uniqueid || !linkedid) return null;
  return {
    uniqueid,
    linkedid,
    channel: message['Channel'] ?? '',
    callerNumber: e164(message['CallerIDNum']),
    exten: message['Exten'] && message['Exten'] !== 's' ? message['Exten'] : null,
    context: message['Context'] ?? null,
    up: message['ChannelStateDesc'] === 'Up',
    at: instant(message, now),
  };
}

const DIAL_STATUS: Record<string, LegDisposition> = {
  ANSWER: 'answered',
  BUSY: 'busy',
  CHANUNAVAIL: 'failed',
  CONGESTION: 'failed',
};

/** `PJSIP/101` → `101`, `101@agents` → `101`: the dialed extension. */
function extensionOf(dialString: string | undefined): string | null {
  const target = (dialString ?? '').split('&')[0]?.split('/').pop()?.split('@')[0] ?? '';
  return target || null;
}

function celEvent(message: AmiMessage, now: Date): CallEvent | null {
  const linkedid = message['LinkedID'];
  if (message['EventName'] !== 'LINKEDID_END' || !linkedid) return null;
  return { kind: 'callEnd', linkedid, at: instant(message, now) };
}

function dialEvent(message: AmiMessage, linkedid: string, at: Date): CallEvent | null {
  const uniqueid = message['DestUniqueid'];
  if (!uniqueid) return null;
  if (message['Event'] === 'DialBegin') {
    return { kind: 'dial', uniqueid, linkedid, extension: extensionOf(message['DialString']), at };
  }
  // DialEnd without a final status (e.g. forwarded) changes nothing.
  const status = message['DialStatus'] ?? '';
  if (!status || status === 'PROGRESS' || status === 'RINGING') return null;
  return { kind: 'dialEnd', uniqueid, linkedid, disposition: DIAL_STATUS[status] ?? 'missed', at };
}

function surveyEvent(message: AmiMessage, linkedid: string, at: Date): CallEvent | null {
  if (message['UserEvent'] !== 'LavinSurvey') return null;
  const score = Number(message['Score']);
  return Number.isInteger(score) && score >= 1 && score <= 5
    ? { kind: 'survey', linkedid, score, at }
    : null;
}

export function toCallEvent(message: AmiMessage, now = new Date()): CallEvent | null {
  if (message['Event'] === 'CEL') return celEvent(message, now);
  const uniqueid = message['Uniqueid'];
  const linkedid = message['Linkedid'];
  if (!uniqueid || !linkedid) return null;
  const at = instant(message, now);
  switch (message['Event']) {
    case 'Newchannel': {
      const channel = channelOf(message, now);
      return channel ? { kind: 'channel', channel } : null;
    }
    case 'Newstate':
      return message['ChannelStateDesc'] === 'Up'
        ? { kind: 'answered', uniqueid, linkedid, at }
        : null;
    case 'Hangup':
      return { kind: 'hangup', uniqueid, linkedid, at };
    case 'DialBegin':
    case 'DialEnd':
      return dialEvent(message, linkedid, at);
    case 'BridgeEnter':
      return { kind: 'bridged', uniqueid, linkedid, at };
    case 'QueueCallerJoin':
      return message['Queue'] ? { kind: 'queued', linkedid, queue: message['Queue'] } : null;
    case 'UserEvent':
      return surveyEvent(message, linkedid, at);
    default:
      return null;
  }
}
