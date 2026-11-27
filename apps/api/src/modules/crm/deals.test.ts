import { pipelinesSchema, type Pipeline } from '@lavin/settings';
import { describe, expect, it } from 'vitest';
import { checkTransition } from './deals.ts';

const pipeline: Pipeline = {
  key: 'b2b',
  name: 'فروش سازمانی',
  stages: [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'proposal', name: 'پیشنهاد', probability: 50, requiresNote: true },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
    { id: 'lost', name: 'ناموفق', probability: 0, outcome: 'lost' },
  ],
  transitions: { new: ['proposal', 'lost'], proposal: ['won', 'lost'] },
};

describe('checkTransition', () => {
  it('allows a listed move', () => {
    expect(checkTransition(pipeline, 'new', { to: 'lost', lostReason: 'بودجه' })).toBeNull();
    expect(checkTransition(pipeline, 'proposal', { to: 'won' })).toBeNull();
  });

  it('refuses with a reason', () => {
    expect(checkTransition(pipeline, 'new', { to: 'won' })).toBe('stage_jump_not_allowed');
    expect(checkTransition(pipeline, 'new', { to: 'closed' })).toBe('unknown_stage');
    expect(checkTransition(pipeline, 'won', { to: 'lost', lostReason: 'x' })).toBe('deal_closed');
    expect(checkTransition(pipeline, 'new', { to: 'lost', lostReason: ' ' })).toBe(
      'lost_reason_required',
    );
    expect(checkTransition(pipeline, 'new', { to: 'proposal' })).toBe('note_required');
  });
});

describe('pipelinesSchema', () => {
  it('accepts a valid pipeline', () => {
    expect(pipelinesSchema.safeParse({ pipelines: [pipeline] }).success).toBe(true);
  });

  it('refuses unknown stages, moves out of terminal stages and duplicate keys', () => {
    const unknown = { ...pipeline, transitions: { new: ['nowhere'] } };
    const reopen = { ...pipeline, transitions: { won: ['new'] } };
    for (const pipelines of [[unknown], [reopen], [pipeline, pipeline]])
      expect(pipelinesSchema.safeParse({ pipelines }).success).toBe(false);
  });
});
