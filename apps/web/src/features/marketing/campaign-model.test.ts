import { describe, expect, it } from 'vitest';
import {
  atTime,
  campaignBody,
  canSubmit,
  decisionCards,
  leadFormBody,
  touchpointBody,
  workspaceBody,
  type TouchpointForm,
} from './campaign-model.ts';

const UNIT = '11111111-1111-4111-8111-111111111111';
const CAMPAIGN = '22222222-2222-4222-8222-222222222222';
/** Local midnight of 1405-12-29 in Tehran, as the date picker gives it. */
const ESFAND_29 = '2027-03-19T20:30:00.000Z';

describe('atTime', () => {
  it('puts the clock time on the chosen Jalali day in Tehran', () => {
    expect(atTime(ESFAND_29, '10:00')).toBe('2027-03-20T06:30:00.000Z');
    expect(atTime(ESFAND_29, '00:00')).toBe(ESFAND_29);
  });

  it('refuses a bad time or day', () => {
    expect(atTime(ESFAND_29, '24:00')).toBeNull();
    expect(atTime(ESFAND_29, '9')).toBeNull();
    expect(atTime('', '10:00')).toBeNull();
  });
});

const period = { starts_at: ESFAND_29, ends_at: '2027-04-19T20:30:00.000Z', budget: '' };

describe('workspace and campaign bodies', () => {
  it('builds a workspace with a rial budget and trimmed text', () => {
    const body = workspaceBody({
      ...period,
      business_unit_id: UNIT,
      name: ' نوروز ',
      goal: ' فروش ',
      market: '',
      budget: '5000000',
    });
    expect(body).toEqual({
      ok: true,
      value: {
        business_unit_id: UNIT,
        name: 'نوروز',
        goal: 'فروش',
        market: '',
        starts_at: ESFAND_29,
        ends_at: '2027-04-19T20:30:00.000Z',
        budget: { amount: '5000000', currency: 'IRR' },
      },
    });
  });

  it('refuses an end before the start, a bad budget or a missing unit', () => {
    const base = { business_unit_id: UNIT, name: 'x', goal: '', market: '' };
    const swapped = { ...base, ...period, starts_at: period.ends_at, ends_at: period.starts_at };
    expect(workspaceBody(swapped).ok).toBe(false);
    expect(workspaceBody({ ...base, ...period, budget: '12.5' }).ok).toBe(false);
    expect(workspaceBody({ ...base, ...period, business_unit_id: '' }).ok).toBe(false);
  });

  it('builds a campaign without a budget', () => {
    const body = campaignBody({ ...period, workspace_id: UNIT, name: 'بهار', objective: ' لید ' });
    expect(body.ok && body.value).toMatchObject({ budget: null, objective: 'لید', name: 'بهار' });
  });
});

const touchpoint: TouchpointForm = {
  channel: 'bale',
  channel_account_id: '',
  content_draft_id: UNIT,
  segment_version_id: 'not-an-id',
  chat_id: ' @lavin ',
  day: ESFAND_29,
  time: '10:00',
  utm_source: ' bale ',
  utm_medium: '',
  utm_campaign: 'nowruz',
  utm_term: '',
  utm_content: '',
};

describe('touchpointBody', () => {
  it('keeps given parts, drops empty UTM parts and schedules in Tehran', () => {
    expect(touchpointBody(touchpoint)).toEqual({
      ok: true,
      value: {
        channel: 'bale',
        channel_account_id: null,
        content_draft_id: UNIT,
        segment_version_id: null,
        chat_id: '@lavin',
        scheduled_at: '2027-03-20T06:30:00.000Z',
        utm: { source: 'bale', campaign: 'nowruz' },
      },
    });
  });

  it('leaves an unscheduled touchpoint without a time and refuses unknown channels', () => {
    const unscheduled = touchpointBody({ ...touchpoint, day: '' });
    expect(unscheduled.ok && unscheduled.value['scheduled_at']).toBeNull();
    expect(touchpointBody({ ...touchpoint, channel: 'fax' }).ok).toBe(false);
    expect(touchpointBody({ ...touchpoint, time: '7' }).ok).toBe(false);
  });
});

describe('leadFormBody', () => {
  it('lists the chosen fields in form order with their required flag', () => {
    const body = leadFormBody({
      title: 'ثبت‌نام',
      consent_text: 'موافقم',
      fields: { email: 'optional', full_name: 'required', phone: 'off' },
    });
    expect(body.ok && body.value['fields']).toEqual([
      { name: 'full_name', required: true },
      { name: 'email', required: false },
    ]);
  });

  it('needs a title, a consent text and a field', () => {
    expect(leadFormBody({ title: 'x', consent_text: 'y', fields: {} }).ok).toBe(false);
    expect(leadFormBody({ title: ' ', consent_text: 'y', fields: { phone: 'required' } }).ok).toBe(
      false,
    );
  });
});

describe('decisionCards', () => {
  const card = (id: string, related: string) => ({
    id,
    title: 'بازبینی کمپین',
    version: 1,
    related: { type: 'marketing_campaign', id: related },
  });
  const columns = [
    { id: 'awaiting', outcome: null, tasks: [card('open', CAMPAIGN), card('other', UNIT)] },
    { id: 'reviewed', outcome: 'reviewed', tasks: [card('done', CAMPAIGN)] },
    { id: 'changes', outcome: 'changes_requested', tasks: [] },
    { id: 'approved', outcome: 'approved', tasks: [] },
  ];

  it('offers the stage outcomes for the campaign’s open cards only', () => {
    expect(decisionCards(columns, { id: CAMPAIGN, status: 'in_review' })).toEqual([
      {
        id: 'open',
        title: 'بازبینی کمپین',
        version: 1,
        choices: [
          { outcome: 'reviewed', columnId: 'reviewed' },
          { outcome: 'changes_requested', columnId: 'changes' },
        ],
      },
    ]);
  });

  it('offers no choice for a stage without decisions; only draft or rejected may be sent', () => {
    expect(decisionCards(columns, { id: CAMPAIGN, status: 'draft' })[0]?.choices).toEqual([]);
    expect([canSubmit('draft'), canSubmit('rejected'), canSubmit('in_review')]).toEqual([
      true,
      true,
      false,
    ]);
  });
});
