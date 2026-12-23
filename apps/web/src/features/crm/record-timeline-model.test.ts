import { describe, expect, it } from 'vitest';
import {
  fieldLabels,
  itemHref,
  olderHref,
  type RecordTimelineItem,
} from './record-timeline-model.ts';

const DEAL = '11111111-1111-4111-8111-111111111111';
const deal = { kind: 'deal', id: DEAL } as const;
const lead = { kind: 'lead', id: DEAL } as const;
const AT = '2026-12-20T10:00:00.000Z';

describe('own timeline of a deal (T-579) or a lead (T-610)', () => {
  it('labels the changed fields it knows and drops the rest', () => {
    expect(fieldLabels(['title', 'amount', 'account_id', 'unknown'])).toEqual([
      'crm.deal.title',
      'crm.deal.amount',
      'crm.field.account_id',
    ]);
    expect(fieldLabels(['status', 'score_override', 'owner_id'])).toEqual([
      'crm.field.status',
      'crm.field.score',
      'crm.field.owner',
    ]);
    expect(fieldLabels(undefined)).toEqual([]);
  });

  it('opens documents under the deal and meetings and tasks on their pages', () => {
    const item = (type: RecordTimelineItem['type'], link?: string): RecordTimelineItem => ({
      type,
      id: 'x',
      at: AT,
      ...(link ? { link } : {}),
    });
    expect(itemHref(deal, item('quote', '/sales/documents/d1'))).toBe(
      `/crm/deals/${DEAL}/documents/d1`,
    );
    expect(itemHref(deal, item('contract', '/sales/documents/d2'))).toBe(
      `/crm/deals/${DEAL}/documents/d2`,
    );
    expect(itemHref(deal, item('meeting', '/meetings/m1'))).toBe('/meetings/m1');
    expect(itemHref(deal, item('task', '/tasks/t1'))).toBe('/tasks/t1');
    expect(itemHref(lead, item('task', '/tasks/t1'))).toBe('/tasks/t1');
    expect(itemHref(deal, item('stage'))).toBeNull();
    expect(itemHref(deal, item('call'))).toBeNull();
  });

  it('pages back on the page itself', () => {
    expect(olderHref(lead, 'abc')).toBe(`/crm/leads/${DEAL}?timeline=abc`);
    expect(olderHref(deal, 'a+b/c')).toBe(`/crm/deals/${DEAL}?timeline=a%2Bb%2Fc`);
    expect(olderHref(deal, null)).toBeNull();
  });
});
