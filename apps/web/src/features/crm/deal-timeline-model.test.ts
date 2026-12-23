import { describe, expect, it } from 'vitest';
import {
  callStatusKey,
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

  it('names the status of a call asked for from the deal page (T-605)', () => {
    expect(callStatusKey('sent')).toBe('cti.scheduled.status.sent');
    expect(callStatusKey('requested')).toBe('cti.scheduled.status.requested');
    expect(callStatusKey('toString')).toBeNull();
    expect(callStatusKey(undefined)).toBeNull();
    const call: DealTimelineItem = { type: 'call', id: 'c1', at: AT, state: 'sent' };
    expect(itemHref(DEAL, call)).toBeNull();
  });
});
