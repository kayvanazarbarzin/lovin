import { translator } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import {
  callText,
  fieldLabels,
  itemHref,
  olderHref,
  type DealTimelineItem,
} from './deal-timeline-model.ts';

const DEAL = '11111111-1111-4111-8111-111111111111';
const AT = '2026-12-20T10:00:00.000Z';

describe('deal timeline (T-579)', () => {
  it('labels the changed fields it knows and drops the rest', () => {
    expect(fieldLabels(['title', 'amount', 'account_id', 'unknown'])).toEqual([
      'crm.deal.title',
      'crm.deal.amount',
      'crm.field.account_id',
    ]);
    expect(fieldLabels(undefined)).toEqual([]);
  });

  it('opens documents under the deal and meetings and tasks on their pages', () => {
    const item = (type: DealTimelineItem['type'], link?: string): DealTimelineItem => ({
      type,
      id: 'x',
      at: AT,
      ...(link ? { link } : {}),
    });
    expect(itemHref(DEAL, item('quote', '/sales/documents/d1'))).toBe(
      `/crm/deals/${DEAL}/documents/d1`,
    );
    expect(itemHref(DEAL, item('contract', '/sales/documents/d2'))).toBe(
      `/crm/deals/${DEAL}/documents/d2`,
    );
    expect(itemHref(DEAL, item('meeting', '/meetings/m1'))).toBe('/meetings/m1');
    expect(itemHref(DEAL, item('task', '/tasks/t1'))).toBe('/tasks/t1');
    expect(itemHref(DEAL, item('stage'))).toBeNull();
  });

  it('pages back on the deal page itself', () => {
    expect(olderHref(DEAL, 'a+b/c')).toBe(`/crm/deals/${DEAL}?timeline=a%2Bb%2Fc`);
    expect(olderHref(DEAL, null)).toBeNull();
  });

  const said = (item: Partial<DealTimelineItem>) =>
    callText({ type: 'call', id: 'c1', at: AT, ...item }, translator('fa'), 'fa');

  it('names the status of a call asked for from the deal page (T-605)', () => {
    expect(said({ state: 'sent' })).toBe('شماره‌گیری شد');
    expect(said({ state: 'requested' })).toBe('در انتظار');
    expect(said({ state: 'toString' })).toBeNull();
    expect(said({})).toBeNull();
    expect(itemHref(DEAL, { type: 'call', id: 'c1', at: AT, state: 'sent' })).toBeNull();
  });

  it('says how an ended call went and how long the talk was (T-608)', () => {
    const sent = { state: 'sent' };
    expect(said({ ...sent, outcome: 'answered', duration_seconds: 192 })).toBe(
      'مشتری پاسخ داد · ۳ دقیقه و ۱۲ ثانیه',
    );
    expect(said({ ...sent, outcome: 'answered', duration_seconds: 42 })).toBe(
      'مشتری پاسخ داد · ۴۲ ثانیه',
    );
    expect(said({ ...sent, outcome: 'answered' })).toBe('مشتری پاسخ داد');
    expect(said({ ...sent, outcome: 'agent_missed' })).toBe('گوشی کارشناس پاسخ نداد');
    expect(said({ ...sent, outcome: 'toString' })).toBe('شماره‌گیری شد');
  });
});
