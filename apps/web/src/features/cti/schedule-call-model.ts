// The scheduled-call form on the contact and case pages (T-585): the number as the API reads it, the
// Tehran day and time as an instant, and the rules of POST /cti/calls/scheduled (a future time within
// 30 days). The server action runs the same check again with its own clock; the API decides last.
// The call-now form (T-600) shares the number rule: POST /cti/calls/dial has no time. Both forms are
// also on the lead page (T-602) and the deal page (T-603).
import { normalizePersian, type MessageKey } from '@lavin/i18n';
import { atTime } from '../marketing/campaign-model.ts';

export type RelatedType = 'contact' | 'case' | 'lead' | 'deal';

export interface Related {
  type: RelatedType;
  id: string;
}

export interface ScheduleForm {
  number: string;
  day: string;
  time: string;
}

export interface DialBody {
  to: string;
  related_type: RelatedType;
  related_id: string;
}

export interface ScheduleBody extends DialBody {
  at: string;
}

type Problem = { ok: false; problem: MessageKey };
export type Checked = { ok: true; body: ScheduleBody } | Problem;

export const RELATED_TYPES: readonly RelatedType[] = ['contact', 'case', 'lead', 'deal'];
export const DEFAULT_TIME = '10:00';
const NUMBER = /^\+?[0-9*#]{2,32}$/u;
const MAX_INPUT = 64;
const MAX_AHEAD_MS = 30 * 24 * 3600 * 1000;

export const SCHEDULE_PROBLEMS = {
  NO_EXTENSION: 'cti.schedule.problem.noExtension',
  FEATURE_DISABLED: 'cti.schedule.problem.off',
  VALIDATION_FAILED: 'cti.schedule.problem.invalid',
} as const satisfies Record<string, MessageKey>;

export const DIAL_PROBLEMS = {
  NO_EXTENSION: 'cti.schedule.problem.noExtension',
  VALIDATION_FAILED: 'cti.dial.problem.invalid',
} as const satisfies Record<string, MessageKey>;

/** The number as the API normalizes it: Latin digits, without spaces, brackets, dots or dashes. */
export function phoneNumber(value: string) {
  return normalizePersian(value).replace(/[\s().-]/gu, '');
}

/** The contact's phone to start the form with; none when the field policy masked it (`***4567`). */
export function knownNumber(phone: string | null | undefined) {
  return phone && !phone.includes('*') ? phone : null;
}

/** POST /cti/calls/dial (T-600): the number and the record it is called from. */
export function dialBody(number: string, related: Related): { ok: true; body: DialBody } | Problem {
  const to = phoneNumber(number);
  if (number.length > MAX_INPUT || !NUMBER.test(to)) {
    return { ok: false, problem: 'cti.schedule.problem.number' };
  }
  return { ok: true, body: { to, related_type: related.type, related_id: related.id } };
}

export function scheduleBody(form: ScheduleForm, related: Related, now = Date.now()): Checked {
  const dial = dialBody(form.number, related);
  if (!dial.ok) return dial;
  const at = form.day ? atTime(form.day, form.time) : null;
  if (!at) return { ok: false, problem: 'cti.schedule.problem.when' };
  const due = Date.parse(at);
  if (due <= now) return { ok: false, problem: 'cti.schedule.problem.past' };
  if (due >= now + MAX_AHEAD_MS) return { ok: false, problem: 'cti.schedule.problem.tooFar' };
  return { ok: true, body: { ...dial.body, at } };
}
