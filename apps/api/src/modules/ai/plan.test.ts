import { describe, expect, it } from 'vitest';
import { planLines } from './plan.ts';

describe('planLines', () => {
  it('reads fields and the text; drops list markers, table pipes and lines without fields', () => {
    expect(planLines('مقدمه\n1. telegram | 0 | S1 | سلام\n| email | ۳ | - | دعوت |')).toEqual([
      { fields: ['telegram', '0', 'S1'], text: 'سلام' },
      { fields: ['email', '۳', '-'], text: 'دعوت' },
    ]);
  });
});
