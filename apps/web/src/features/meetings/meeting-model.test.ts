import { describe, expect, it } from 'vitest';
import { problemKey } from '../../lib/problems.ts';
import {
  joinCode,
  joinMessage,
  joinState,
  MEETING_PROBLEMS,
  meetingBody,
  relatedHref,
  type MeetingForm,
} from './meeting-model.ts';

const DEAL = '0f8fad5b-d9cb-469f-a165-70867728950e';
const USER = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
/** Any instant of 1405-12-29 in Tehran, as the date picker gives it. */
const ESFAND_29 = '2027-03-20T12:00:00.000Z';
const related = { type: 'deal', id: DEAL } as const;
const form: MeetingForm = {
  title: ' جلسهٔ معرفی ',
  day: ESFAND_29,
  start: '10:00',
  end: '11:30',
  users: [USER, USER],
  guests: [
    { name: ' سارا احمدی ', email: ' sara@example.test ' },
    { name: '', email: '' },
    { name: 'علی', email: '' },
  ],
};

describe('meeting form', () => {
  it('turns a Jalali day and Tehran times into the API body', () => {
    expect(meetingBody(form, related)).toEqual({
      ok: true,
      value: {
        title: 'جلسهٔ معرفی',
        related_type: 'deal',
        related_id: DEAL,
        starts_at: '2027-03-20T06:30:00.000Z',
        ends_at: '2027-03-20T08:00:00.000Z',
        invitees: [
          { user_id: USER },
          { name: 'سارا احمدی', email: 'sara@example.test' },
          { name: 'علی' },
        ],
      },
    });
  });

  it('refuses a missing title, day or clock, an end before the start and a bad guest', () => {
    const code = (patch: Partial<MeetingForm>) => {
      const result = meetingBody({ ...form, ...patch }, related);
      return result.ok ? 'ok' : result.code;
    };
    expect(code({ title: '  ' })).toBe('MEETING_TITLE');
    expect(code({ title: 'x'.repeat(201) })).toBe('MEETING_TITLE');
    expect(code({ day: '' })).toBe('MEETING_TIME');
    expect(code({ start: '25:00' })).toBe('MEETING_TIME');
    expect(code({ end: '10:00' })).toBe('MEETING_ORDER');
    expect(code({ guests: [{ name: '', email: 'a@b.test' }] })).toBe('MEETING_GUEST');
    expect(code({ guests: [{ name: 'علی', email: 'not-an-email' }] })).toBe('MEETING_GUEST');
    const many = Array.from({ length: 11 }, (_, index) => ({ name: `مهمان ${index}`, email: '' }));
    expect(code({ guests: many })).toBe('MEETING_GUEST');
    expect(code({ users: [], guests: [] })).toBe('ok');
  });

  it('names a message for each problem code, and falls back by status', () => {
    expect(problemKey(MEETING_PROBLEMS, { status: 422, code: 'MEETING_TOO_LONG' })).toBe(
      'meeting.problem.tooLong',
    );
    expect(problemKey(MEETING_PROBLEMS, { status: 422, code: 'UNKNOWN_INVITEE' })).toBe(
      'meeting.problem.unknownInvitee',
    );
    expect(problemKey(MEETING_PROBLEMS, { status: 404, code: 'NOT_FOUND' })).toBe(
      'common.notFound',
    );
    expect(problemKey(MEETING_PROBLEMS, { status: 403, code: 'AUTHZ_DENIED' })).toBe(
      'common.forbidden',
    );
  });
});

describe('joining', () => {
  const start = Date.parse('2027-03-20T06:30:00.000Z');
  const meeting = { starts_at: '2027-03-20T06:30:00.000Z', ends_at: '2027-03-20T07:30:00.000Z' };
  const minutes = (count: number) => count * 60_000;

  it('opens the room from 15 minutes before the start until 30 minutes after the end', () => {
    expect(joinState(meeting, start - minutes(16))).toBe('early');
    expect(joinState(meeting, start - minutes(15))).toBe('open');
    expect(joinState(meeting, start + minutes(90))).toBe('open');
    expect(joinState(meeting, start + minutes(91))).toBe('ended');
  });

  it('maps the token answer to the page message', () => {
    expect(joinCode(409)).toBe('ended');
    expect(joinCode(503)).toBe('off');
    expect(joinCode(404)).toBe('failed');
    expect(joinMessage('ended')).toBe('meeting.problem.ended');
    expect(joinMessage('off')).toBe('meeting.problem.notConfigured');
    expect(joinMessage('failed')).toBe('common.error');
    expect(joinMessage('<script>')).toBeNull();
    expect(joinMessage('toString')).toBeNull();
    expect(joinMessage(undefined)).toBeNull();
  });

  it('links a meeting to its lead or deal', () => {
    expect(relatedHref({ related_type: 'lead', related_id: DEAL })).toBe(`/crm/leads/${DEAL}`);
    expect(relatedHref({ related_type: 'deal', related_id: DEAL })).toBe(`/crm/deals/${DEAL}`);
  });
});
