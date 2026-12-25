import { describe, expect, it } from 'vitest';
import {
  approvalState,
  draftBody,
  draftProblem,
  headline,
  outcomes,
  type DraftForm,
} from './broadcast-model.ts';

const form: DraftForm = {
  accountId: 'a1',
  audience: 'contacts',
  contactIds: ['c1'],
  segmentVersionId: '',
  subject: ' جشنواره ',
  text: ' سلام ',
};

describe('a new broadcast draft', () => {
  it('names the first thing that is missing', () => {
    expect(draftProblem(form, undefined)).toBe('broadcast.missing.account');
    expect(draftProblem({ ...form, contactIds: [] }, 'bale')).toBe('broadcast.missing.contacts');
    expect(draftProblem({ ...form, audience: 'segment' }, 'bale')).toBe(
      'broadcast.missing.segment',
    );
    expect(draftProblem({ ...form, subject: ' ' }, 'email')).toBe('broadcast.missing.subject');
    expect(draftProblem({ ...form, text: '\n' }, 'email')).toBe('broadcast.missing.text');
  });

  it('needs a subject only for an email account', () => {
    expect(draftProblem({ ...form, subject: '' }, 'bale')).toBeNull();
    expect(draftProblem(form, 'email')).toBeNull();
  });

  it('sends either the contacts or the segment version', () => {
    expect(draftBody(form, ['12'])).toEqual({
      ...{ account_id: 'a1', contact_ids: ['12'], subject: 'جشنواره', text: 'سلام' },
    });
    const segment = { ...form, audience: 'segment', segmentVersionId: 's1', subject: '' } as const;
    expect(draftBody(segment, [])).toEqual({
      ...{ account_id: 'a1', segment_version_id: 's1', text: 'سلام' },
    });
  });
});

describe('a broadcast on its page', () => {
  it('lists the outcomes that happened, sent ones first, and keeps an unknown code', () => {
    expect(outcomes({ no_consent: 2, requested: 5, opted_out: 0, blocked: 1 })).toEqual([
      { code: 'requested', label: 'broadcast.outcome.requested', count: 5 },
      { code: 'no_consent', label: 'broadcast.outcome.no_consent', count: 2 },
      { code: 'blocked', label: null, count: 1 },
    ]);
  });

  it('offers the approval to a second person only', () => {
    const draft = { status: 'draft', created_by: 'u1' } as const;
    expect(approvalState(draft, { id: 'u1', mayApprove: true })).toBe('own');
    expect(approvalState(draft, { id: 'u2', mayApprove: true })).toBe('approve');
    expect(approvalState(draft, { id: 'u2', mayApprove: false })).toBe('waiting');
    const approved = { ...draft, status: 'approved' } as const;
    expect(approvalState(approved, { id: 'u2', mayApprove: true })).toBe('approved');
  });

  it('is named by its subject, else by the start of its text', () => {
    expect(headline({ subject: 'جشنواره', text: 'سلام' })).toBe('جشنواره');
    expect(headline({ subject: null, text: 'سلام\nدوست من' })).toBe('سلام دوست من');
    expect(headline({ subject: null, text: 'آ'.repeat(100) })).toBe(`${'آ'.repeat(80)}…`);
  });
});
