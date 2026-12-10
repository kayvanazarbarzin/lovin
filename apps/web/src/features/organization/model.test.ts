import { translator } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import { outcomeMessage, weekOrder } from './model.ts';

describe('organization model (T-348)', () => {
  it('orders the weekdays from the tenant week start', () => {
    expect(weekOrder('saturday')).toEqual([6, 0, 1, 2, 3, 4, 5]);
    expect(weekOrder('sunday')).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(weekOrder('monday')).toEqual([1, 2, 3, 4, 5, 6, 0]);
  });

  it('maps refusals to messages, unknown codes to the generic error', () => {
    const t = translator('en');
    expect(outcomeMessage({ ok: true }, 'organization.done.saved', t)).toBe('Saved.');
    expect(
      outcomeMessage({ ok: false, code: 'CALENDAR_CHANGED' }, 'organization.done.saved', t),
    ).toBe('Someone else changed this calendar; reload the page.');
    expect(outcomeMessage({ ok: false, code: 'X' }, 'organization.done.saved', t)).toBe(
      t('common.error'),
    );
  });
});
