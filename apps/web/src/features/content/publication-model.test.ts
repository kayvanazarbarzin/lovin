import { describe, expect, it } from 'vitest';
import { problemKey } from '../../lib/problems.ts';
import {
  canRetime,
  effectiveTime,
  evidenceBody,
  evidenceFiles,
  imageRenders,
  isInFlight,
  needsEvidence,
  openReview,
  providerKey,
  PUBLICATION_PROBLEMS,
  publishAccounts,
  targetBody,
  type Publication,
} from './publication-model.ts';
import type { Render } from './template-model.ts';

const ACCOUNT = '0f8fad5b-d9cb-469f-a165-70867728950e';
const RENDER = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
/** Any instant of 1405-12-29 in Tehran, as the date picker gives it. */
const ESFAND_29 = '2027-03-20T12:00:00.000Z';
const form = {
  account_id: ACCOUNT,
  chat_id: ' @lavin_news ',
  render_id: '',
  day: '',
  time: '10:00',
};

const publication = (patch: Partial<Publication>): Publication => ({
  ...{ id: RENDER, review_id: RENDER, version_number: 2, account_id: ACCOUNT },
  ...{ provider: 'bale', chat_id: '@lavin_news', render_id: null, publish_at: null },
  ...{ status: 'scheduled', method: null, provider_ref: null, bundle: null, task_id: null },
  ...{ evidence: null, error: null, version: 1 },
  ...patch,
});

describe('publication target form (T-572)', () => {
  it('sends the review time without a day and the Tehran instant of a Jalali day and time', () => {
    expect(targetBody(form)).toEqual({
      ok: true,
      value: { account_id: ACCOUNT, chat_id: '@lavin_news' },
    });
    expect(targetBody({ ...form, day: ESFAND_29, time: '09:30', render_id: RENDER })).toEqual({
      ok: true,
      value: {
        account_id: ACCOUNT,
        chat_id: '@lavin_news',
        render_id: RENDER,
        publish_at: '2027-03-20T06:00:00.000Z',
      },
    });
  });

  it('refuses a missing account or chat, an over-long chat and a bad clock time', () => {
    const refused = { ok: false, code: 'VALIDATION_FAILED' };
    expect(targetBody({ ...form, account_id: '' })).toEqual(refused);
    expect(targetBody({ ...form, chat_id: '   ' })).toEqual(refused);
    expect(targetBody({ ...form, chat_id: 'x'.repeat(65) })).toEqual(refused);
    expect(targetBody({ ...form, day: ESFAND_29, time: '25:00' })).toEqual(refused);
  });
});

describe('publication evidence (T-572)', () => {
  it('takes an https link and/or a card file, never neither or a plain http link', () => {
    expect(evidenceBody(' https://ble.ir/lavin_news/12 ', '')).toEqual({
      ok: true,
      value: { url: 'https://ble.ir/lavin_news/12' },
    });
    expect(evidenceBody('', RENDER)).toEqual({ ok: true, value: { attachment_id: RENDER } });
    expect(evidenceBody('http://ble.ir/x', '')).toEqual({ ok: false, code: 'EVIDENCE_LINK' });
    expect(evidenceBody('javascript:alert(1)', '')).toEqual({ ok: false, code: 'EVIDENCE_LINK' });
    expect(evidenceBody(' ', '')).toEqual({ ok: false, code: 'EVIDENCE_REQUIRED' });
  });

  it('offers only card files the virus scan did not refuse', () => {
    const files = [
      { id: '1', file_name: 'shot.png', scan_status: 'clean' },
      { id: '2', file_name: 'bad.png', scan_status: 'infected' },
    ];
    expect(evidenceFiles(files).map((file) => file.id)).toEqual(['1']);
  });
});

describe('publication states (T-572)', () => {
  it('goes out at the later of its own time and the review’s', () => {
    const review = { id: RENDER, version_number: 2, status: 'scheduled', publish_at: ESFAND_29 };
    const later = '2027-03-20T20:00:00.000Z';
    expect(effectiveTime(publication({}), review)).toBe(ESFAND_29);
    expect(effectiveTime(publication({ publish_at: later }), review)).toBe(later);
    expect(effectiveTime(publication({ publish_at: later }), undefined)).toBe(later);
    expect(effectiveTime(publication({}), { ...review, publish_at: null })).toBeNull();
  });

  it('refreshes while posting, retimes only scheduled targets, asks evidence of manual or failed', () => {
    expect(isInFlight([publication({}), publication({ status: 'publishing' })])).toBe(true);
    expect(isInFlight([publication({ status: 'published' })])).toBe(false);
    expect(canRetime(publication({}))).toBe(true);
    expect(canRetime(publication({ status: 'publishing' }))).toBe(false);
    expect(needsEvidence(publication({ status: 'awaiting_manual' }))).toBe(true);
    expect(needsEvidence(publication({ status: 'failed' }))).toBe(true);
    expect(needsEvidence(publication({ status: 'published' }))).toBe(false);
  });

  it('finds the open review, publish accounts and image renders of the reviewed version', () => {
    const reviews = [
      { id: '1', version_number: 1, status: 'superseded', publish_at: null },
      { id: '2', version_number: 2, status: 'approved', publish_at: null },
    ];
    expect(openReview(reviews)?.id).toBe('2');
    expect(openReview(reviews.slice(0, 1))).toBeUndefined();
    const accounts = [
      { id: 'a', provider: 'bale', display_name: 'بله' },
      { id: 'b', provider: 'email', display_name: 'ایمیل' },
      { id: 'c', provider: 'rubika', display_name: 'روبیکا', status: 'disabled' },
    ];
    expect(publishAccounts(accounts).map((account) => account.id)).toEqual(['a']);
    const render = (patch: Partial<Render>) => ({
      status: 'done',
      version_number: 2,
      kind: 'post',
      ...patch,
    });
    const renders = [
      render({ id: 'ok' }),
      render({ id: 'old', version_number: 1 }),
      render({ id: 'mail', kind: 'email' }),
      render({ id: 'queued', status: 'queued' }),
    ] as Render[];
    expect(imageRenders(renders, 2).map((item) => item.id)).toEqual(['ok']);
  });

  it('names publish providers and maps each API problem to a Persian message key', () => {
    expect(providerKey('rubika')).toBe('channels.provider.rubika');
    expect(providerKey('email')).toBe('publication.provider.other');
    const early = { status: 422, code: 'PUBLISH_TIME_TOO_EARLY' };
    expect(problemKey(PUBLICATION_PROBLEMS, early)).toBe(
      'publication.problem.PUBLISH_TIME_TOO_EARLY',
    );
    expect(problemKey(PUBLICATION_PROBLEMS, { status: 412, code: 'VERSION_CONFLICT' })).toBe(
      'publication.problem.VERSION_CONFLICT',
    );
    expect(problemKey(PUBLICATION_PROBLEMS, { status: 404, code: 'NOT_FOUND' })).toBe(
      'common.notFound',
    );
  });
});
