// What a timeline says in words about the codes the API gives (T-608, T-609): a call asked for from
// a record's page — its status, or once it has ended how it went and the talk time — and, in the
// contact's 360 view, how a recorded call went and which way a message travelled. Pure, unit-tested.
import { formatNumber, type Locale, type MessageKey, type Translate } from '@lavin/i18n';
import { CALL_STATUSES, STATUS_KEYS, type CallStatus } from '../cti/scheduled-calls-model.ts';

/** The fields of a call asked for from a record's page; `state` also holds a document's state. */
export interface DialedCall {
  state?: string;
  outcome?: string;
  duration_seconds?: number;
}

/** The status text of a call item; a status the page does not know shows none. */
function callStatusKey(state: string | undefined): MessageKey | null {
  const known = (CALL_STATUSES as readonly string[]).includes(state ?? '');
  return known ? STATUS_KEYS[state as CallStatus] : null;
}

const OUTCOME_KEYS: Readonly<Record<string, MessageKey>> = {
  answered: 'crm.call.outcome.answered',
  missed: 'crm.call.outcome.missed',
  busy: 'crm.call.outcome.busy',
  failed: 'crm.call.outcome.failed',
  agent_missed: 'crm.call.outcome.agentMissed',
};

function talkTime(total: number, t: Translate, locale: Locale) {
  const minutes = formatNumber(Math.floor(total / 60), locale);
  const seconds = formatNumber(total % 60, locale);
  return total < 60
    ? t('crm.call.talk.seconds', { seconds })
    : t('crm.call.talk.minutes', { minutes, seconds });
}

/** What the page says about a call: how it went and the talk time, else the request's status. */
export function callText(item: DialedCall, t: Translate, locale: Locale): string | null {
  const outcome = Object.hasOwn(OUTCOME_KEYS, item.outcome ?? '')
    ? OUTCOME_KEYS[item.outcome as string]
    : undefined;
  const key = outcome ?? callStatusKey(item.state);
  if (!key) return null;
  return item.duration_seconds === undefined
    ? t(key)
    : `${t(key)} · ${talkTime(item.duration_seconds, t, locale)}`;
}

const CODES: Readonly<Record<string, Readonly<Record<string, MessageKey>>>> = {
  call: {
    answered: 'crm.timeline.call.answered',
    missed: 'crm.timeline.call.missed',
    busy: 'crm.timeline.call.busy',
    failed: 'crm.timeline.call.failed',
    voicemail: 'crm.timeline.call.voicemail',
    transferred: 'crm.timeline.call.transferred',
    inbound: 'crm.timeline.call.inbound',
    outbound: 'crm.timeline.call.outbound',
    internal: 'crm.timeline.call.internal',
  },
  message: {
    in: 'crm.timeline.message.in',
    out: 'crm.timeline.message.out',
    note: 'crm.timeline.message.note',
  },
};

/** The words of a 360 view item: a code in words, a title as it is, a dialed call as above. */
export function contactItemText(
  item: DialedCall & { type: string; summary?: string },
  t: Translate,
  locale: Locale,
): string {
  const codes = CODES[item.type] ?? {};
  if (item.summary === undefined) return callText(item, t, locale) ?? '';
  const key = Object.hasOwn(codes, item.summary) ? codes[item.summary] : undefined;
  return key ? t(key) : item.summary;
}
