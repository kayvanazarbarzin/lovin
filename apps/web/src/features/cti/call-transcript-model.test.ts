import { describe, expect, it } from 'vitest';
import { reviewable, statusFilter } from './call-transcript-model.ts';

describe('call transcript queue (T-522)', () => {
  it('shows the transcripts waiting for review unless a known status or all is asked for', () => {
    expect(statusFilter(undefined)).toBe('review');
    expect(statusFilter('reviewed')).toBe('reviewed');
    expect(statusFilter('failed')).toBe('failed');
    expect(statusFilter('all')).toBe('all');
    expect(statusFilter('deleted')).toBe('review');
    expect(statusFilter("review' OR 1=1")).toBe('review');
  });

  it('lets a person correct only text that speech to text has finished', () => {
    expect(reviewable('review')).toBe(true);
    expect(reviewable('reviewed')).toBe(true);
    expect(reviewable('queued')).toBe(false);
    expect(reviewable('running')).toBe(false);
    expect(reviewable('failed')).toBe(false);
  });
});
