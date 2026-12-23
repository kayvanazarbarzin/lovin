import { describe, expect, it } from 'vitest';
import { problemKey } from '../../lib/problems.ts';
import {
  DIAL_PROBLEMS,
  dialBody,
  knownNumber,
  phoneNumber,
  RELATED_TYPES,
  SCHEDULE_PROBLEMS,
  scheduleBody,
} from './schedule-call-model.ts';

const CONTACT = '0f8fad5b-d9cb-469f-a165-70867728950e';
const related = { type: 'contact', id: CONTACT } as const;
/** Any instant of 1405-12-29 in Tehran, as the date picker gives it. */
const ESFAND_29 = '2027-03-20T12:00:00.000Z';
const NOW = Date.parse('2027-03-19T00:00:00.000Z');
const DAY = 24 * 3600 * 1000;

describe('scheduled call form', () => {
  it('turns a Persian number, a Jalali day and a Tehran time into the API body', () => {
    const form = { number: '۰۹۱۲ (۱۲۳) ۴۵-۶۷', day: ESFAND_29, time: '10:30' };
    expect(scheduleBody(form, related, NOW)).toEqual({
      ok: true,
      body: {
        to: '09121234567',
        at: '2027-03-20T07:00:00.000Z',
        related_type: 'contact',
        related_id: CONTACT,
      },
    });
  });

  it('keeps a leading plus, star and hash like the API', () => {
    expect(phoneNumber(' +98 21-8888 ')).toBe('+98218888');
    expect(phoneNumber('*101#')).toBe('*101#');
  });

  it('does not start the form with a masked phone', () => {
    expect(knownNumber('۰۹۱۲۱۲۳۴۵۶۷')).toBe('۰۹۱۲۱۲۳۴۵۶۷');
    expect(knownNumber('*******4567')).toBeNull();
    expect(knownNumber(undefined)).toBeNull();
  });

  it('refuses a bad number, a missing day or time, a past time and a time 30 days ahead', () => {
    const good = { number: '101', day: ESFAND_29, time: '10:30' };
    const check = (change: Partial<typeof good>, now = NOW) =>
      scheduleBody({ ...good, ...change }, related, now);
    expect(check({ number: '' })).toEqual({ ok: false, problem: 'cti.schedule.problem.number' });
    expect(check({ number: '1' }).ok).toBe(false);
    expect(check({ number: '0912abc' }).ok).toBe(false);
    expect(check({ number: `${'1'.repeat(20)}${' '.repeat(50)}` }).ok).toBe(false);
    expect(check({ day: '' })).toEqual({ ok: false, problem: 'cti.schedule.problem.when' });
    expect(check({ time: '25:00' })).toEqual({ ok: false, problem: 'cti.schedule.problem.when' });
    const after = Date.parse('2027-03-20T07:00:00.000Z');
    expect(check({}, after)).toEqual({ ok: false, problem: 'cti.schedule.problem.past' });
    const tooEarly = Date.parse('2027-03-20T07:00:00.000Z') - 30 * DAY;
    expect(check({}, tooEarly)).toEqual({ ok: false, problem: 'cti.schedule.problem.tooFar' });
    expect(check({}, tooEarly + 1).ok).toBe(true);
  });

  it('names the refusals of the API', () => {
    const conflict = { status: 409, code: 'NO_EXTENSION' };
    expect(problemKey(SCHEDULE_PROBLEMS, conflict)).toBe('cti.schedule.problem.noExtension');
    const off = { status: 404, code: 'FEATURE_DISABLED' };
    expect(problemKey(SCHEDULE_PROBLEMS, off)).toBe('cti.schedule.problem.off');
    expect(problemKey(SCHEDULE_PROBLEMS, { status: 403, code: 'X' })).toBe('common.forbidden');
  });
});

describe('T-600: call now', () => {
  it('sends the number as the API reads it, with the record it is called from', () => {
    expect(dialBody('۰۲۱-۸۸۸۸ ۱۲۳۴', { type: 'case', id: CONTACT })).toEqual({
      ok: true,
      body: { to: '02188881234', related_type: 'case', related_id: CONTACT },
    });
    expect(dialBody('+98 912 123 4567', related)).toMatchObject({ body: { to: '+989121234567' } });
  });

  it('calls from a lead page (T-602) and a deal page (T-603) too', () => {
    expect(RELATED_TYPES).toEqual(['contact', 'case', 'lead', 'deal']);
    expect(dialBody('09121234567', { type: 'lead', id: CONTACT })).toEqual({
      ok: true,
      body: { to: '09121234567', related_type: 'lead', related_id: CONTACT },
    });
    expect(dialBody('09121234567', { type: 'deal', id: CONTACT })).toMatchObject({
      body: { related_type: 'deal', related_id: CONTACT },
    });
  });

  it("refuses what the API would refuse, with the scheduled form's words", () => {
    for (const number of ['', '1', 'abc', '۰'.repeat(33), `0912${' '.repeat(61)}`]) {
      expect(dialBody(number, related)).toEqual({
        ok: false,
        problem: 'cti.schedule.problem.number',
      });
    }
    expect(problemKey(DIAL_PROBLEMS, { status: 409, code: 'NO_EXTENSION' })).toBe(
      'cti.schedule.problem.noExtension',
    );
    expect(problemKey(DIAL_PROBLEMS, { status: 400, code: 'VALIDATION_FAILED' })).toBe(
      'cti.dial.problem.invalid',
    );
    expect(problemKey(DIAL_PROBLEMS, { status: 403, code: 'X' })).toBe('common.forbidden');
  });
});
