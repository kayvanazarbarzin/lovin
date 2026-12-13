import { describe, expect, it } from 'vitest';
import { awaitsDecision, type CallAnalysis } from './call-analysis-model.ts';

const analysis = (patch: Partial<CallAnalysis>): CallAnalysis => ({
  id: 'a',
  call_id: 'c',
  transcript_id: 't',
  status: 'done',
  error: null,
  transcript_version: 1,
  summary: 'خلاصه',
  sentiment: 'negative',
  complaint: true,
  model_version: 'm',
  prompt_version: 1,
  decision: null,
  case_id: null,
  decided_by: null,
  decided_at: null,
  version: 2,
  updated_at: '2026-12-13T10:00:00Z',
  ...patch,
});

describe('call analysis decision', () => {
  it('asks a person only about an unanswered complaint', () => {
    expect(awaitsDecision(analysis({}))).toBe(true);
    expect(awaitsDecision(analysis({ complaint: false }))).toBe(false);
    expect(awaitsDecision(analysis({ status: 'queued' }))).toBe(false);
    expect(awaitsDecision(analysis({ decision: 'dismissed' }))).toBe(false);
  });
});
