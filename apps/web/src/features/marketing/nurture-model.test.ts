import { describe, expect, it } from 'vitest';
import { blankRow, rowOf, stepsOf } from './nurture-model.ts';

const account = '00000000-0000-4000-8000-000000000001';

describe('nurture editor rows', () => {
  it('turns rows into steps with 0-based forward branch targets', () => {
    const rows = [
      { ...blankRow('wait'), hours: '24' },
      { ...blankRow('send'), account_id: account, text: ' سلام ' },
      { ...blankRow('branch'), hours: '48', then: '4', else: '5' },
      blankRow('exit'),
    ];
    const result = stepsOf(rows);
    expect(result).toEqual({
      ok: true,
      steps: [
        { type: 'wait', hours: 24 },
        { type: 'send', channel: 'email', account_id: account, text: 'سلام' },
        { type: 'branch', event: 'link_clicked', within_hours: 48, then: 3, else: 4 },
        { type: 'exit' },
      ],
    });
    if (result.ok)
      expect(rowOf(result.steps[2] ?? { type: 'exit' })).toMatchObject({
        then: '4',
        else: '5',
        hours: '48',
      });
  });

  it('names the rows that are not valid', () => {
    const rows = [
      { ...blankRow('send'), account_id: 'x', text: 'سلام' },
      { ...blankRow('branch'), then: '1', else: '3' },
      { ...blankRow('wait'), hours: '0' },
    ];
    expect(stepsOf(rows)).toEqual({ ok: false, invalid: [1, 2, 3] });
    expect(stepsOf([])).toEqual({ ok: false, invalid: [1] });
  });
});
