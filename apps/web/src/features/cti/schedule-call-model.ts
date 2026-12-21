// The scheduled-call form on the contact and case pages (T-585): the number as the API reads it, the
// Tehran day and time as an instant, and the rules of POST /cti/calls/scheduled (a future time within
// 30 days). The server action runs the same check again with its own clock; the API decides last.
import { normalizePersian, type MessageKey } from '@lavin/i18n';
import { atTime } from '../marketing/campaign-model.ts';

export type RelatedType = 'contact' | 'case';

export interface Related {
  type: RelatedType;
  id: string;
}

export interface ScheduleForm {
  number: string;
  day: string;
  time: string;
}

export interface ScheduleBody {
  to: string;
  at: string;
  related_type: RelatedType;
  related_id: string;
}

export type Checked = { ok: true; body: ScheduleBody } | { ok: false; problem: MessageKey };

export const RELATED_TYPES: readonly RelatedType[] = ['contact', 'case'];
export const DEFAULT_TIME = '10:00';
const NUMBER = /^\+?[0-9*#]{2,32}$/u;
const MAX_INPUT = 64;
const MAX_AHEAD_MS = 30 * 24 * 3600 * 1000;

export const SCHEDULE_PROBLEMS = {
  NO_EXTENSION: 'cti.schedule.problem.noExtension',
  FEATURE_DISABLED: 'cti.schedule.problem.off',
  VALIDATION_FAILED: 'cti.schedule.problem.invalid',
} as const satisfies Record<string, MessageKey>;

/** The number as the API normalizes it: Latin digits, without spaces, brackets, dots or dashes. */
export function phoneNumber(value: string) {
  return normalizePersian(value).replace(/[\s().-]/gu, '');
}

/** The contact's phone to start the form with; none when the field policy masked it (`***4567`). */
export function knownNumber(phone: string | null | undefined) {
  return phone && !phone.includes('*') ? phone : null;
}

export function scheduleBody(form: ScheduleForm, related: Related, now = Date.now()): Checked {
  const to = phoneNumber(form.number);
  if (form.number.length > MAX_INPUT || !NUMBER.test(to)) {
    return { ok: false, problem: 'cti.schedule.problem.number' };
  }
  const at = form.day ? atTime(form.day, form.time) : null;
  if (!at) return { ok: false, problem: 'cti.schedule.problem.when' };
  const due = Date.parse(at);
  if (due <= now) return { ok: false, problem: 'cti.schedule.problem.past' };
  if (due >= now + MAX_AHEAD_MS) return { ok: false, problem: 'cti.schedule.problem.tooFar' };
  return { ok: true, body: { to, at, related_type: related.type, related_id: related.id } };
}
