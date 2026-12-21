import { toLatinDigits } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import {
  dayOf,
  dealBody,
  moveCard,
  moveNeeds,
  readAmount,
  refusalKey,
  validDealBody,
  visibleDeals,
  type Deal,
  type DealBoard,
  type DealCard,
} from './deal-model.ts';

const card = (id: string, stage: string, extra: Partial<DealCard> = {}): DealCard => ({
  id,
  title: `deal ${id}`,
  amount: null,
  owner_id: null,
  owner_name: null,
  stage_id: stage,
  pipeline_version: 1,
  allowed_targets: [],
  version: 1,
  ...extra,
});

const column = (id: string, deals: DealCard[], outcome: 'won' | 'lost' | null = null) => ({
  id,
  name: id,
  probability: 0,
  outcome,
  deals,
});

describe('deal page model (T-541)', () => {
  it('search and "mine only" filter the loaded cards', () => {
    const cards = [
      card('1', 'new', { title: 'Server rack', owner_id: 'me' }),
      card('2', 'new', { title: 'Printer' }),
    ];
    expect(visibleDeals(cards, { q: ' rack ', mine: false }).map((item) => item.id)).toEqual(['1']);
    expect(visibleDeals(cards, { q: '', mine: true }, 'me').map((item) => item.id)).toEqual(['1']);
    expect(visibleDeals(cards, { q: '', mine: true })).toEqual([]);
  });

  it('a local move puts the card first on its new stage and takes it off the old one', () => {
    const board: DealBoard = {
      id: 'sales',
      name: 'Sales',
      version: 2,
      columns: [column('new', [card('1', 'new')]), column('won', [card('2', 'won')])],
    };
    const moved = moveCard(board, '1', 'won');
    expect(moved.columns[0]?.deals).toEqual([]);
    expect(moved.columns[1]?.deals.map((item) => [item.id, item.stage_id])).toEqual([
      ['1', 'won'],
      ['2', 'won'],
    ]);
    expect(moveCard(board, 'missing', 'won')).toBe(board);
  });

  it('every guard refusal of the API has its sentence', () => {
    const reasons = [
      'unknown_stage',
      'deal_closed',
      'stage_jump_not_allowed',
      'lost_reason_required',
      'note_required',
      'pipeline_missing',
    ];
    for (const reason of reasons)
      expect(refusalKey({ status: 409, detail: reason })).toBe(`crm.deal.refused.${reason}`);
    expect(refusalKey({ status: 412 })).toBe('crm.problem.stale');
    expect(refusalKey({ status: 404 })).toBe('common.forbidden');
    expect(refusalKey({ status: 409, detail: 'other' })).toBe('common.error');
  });

  it('a lost reason is asked for only on an allowed move to a lost stage', () => {
    const lost = column('lost', [], 'lost');
    expect(moveNeeds(lost, card('1', 'new', { allowed_targets: ['lost'] }))).toBe('lost_reason');
    expect(moveNeeds(lost, card('1', 'new'))).toBeNull();
    expect(
      moveNeeds(column('won', [], 'won'), card('1', 'new', { allowed_targets: ['won'] })),
    ).toBeNull();
  });

  it('reads amounts with Persian digits and separators', () => {
    expect(readAmount('۱٬۲۵۰٬۰۰۰', toLatinDigits)).toBe(1250000);
    expect(readAmount(' ', toLatinDigits)).toBeNull();
    expect(readAmount('12.345', toLatinDigits)).toBe('invalid');
    expect(readAmount('abc', toLatinDigits)).toBe('invalid');
  });

  it('a create sends the given fields; an edit sends only changes, and null clears', () => {
    const entry = {
      title: ' Rack ',
      amount: '',
      contact_id: 'c1',
      account_id: '',
      expected_close: '2026-12-20',
      forecast_category: '',
    };
    expect(dealBody(entry, null)).toEqual({
      title: 'Rack',
      contact_id: 'c1',
      expected_close: '2026-12-20',
    });
    const base = {
      title: 'Rack',
      amount: 10,
      contact_id: 'c1',
      account_id: 'a1',
      expected_close: '2026-12-20',
      forecast_category: 'commit',
    } as Deal;
    expect(dealBody(entry, null, base)).toEqual({
      amount: null,
      account_id: null,
      forecast_category: null,
    });
  });

  it('reads the picked day in Tehran (T-504)', () => {
    expect(dayOf('2026-12-19T20:30:00.000Z')).toBe('2026-12-20');
    expect(dayOf('2026-12-20')).toBe('2026-12-20');
  });

  it('checks a deal body before the API: known fields only, a new deal names its pipeline (T-576)', () => {
    const body = { title: 'سرور', amount: 10, pipeline_key: 'b2b', expected_close: '2026-12-30' };
    expect(validDealBody(body, true)).toBe(true);
    expect(validDealBody({ ...body, lead_id: '11111111-1111-4111-8111-111111111111' }, true)).toBe(
      false,
    );
    expect(validDealBody({ ...body, pipeline_key: '' }, true)).toBe(false);
    expect(validDealBody({ ...body, expected_close: '1405/10/09' }, true)).toBe(false);
    expect(validDealBody({ ...body, contact_id: 'x' }, true)).toBe(false);
    expect(validDealBody({ title: 'سرور' }, false)).toBe(true);
    expect(validDealBody({ title: 'سرور', pipeline_key: 'b2b' }, false)).toBe(false);
  });
});
