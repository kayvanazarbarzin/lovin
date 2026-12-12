import { describe, expect, it } from 'vitest';
import {
  blankExperiment,
  experimentBody,
  percent,
  stateOf,
  type Experiment,
} from './experiment-model.ts';

const filled = {
  ...blankExperiment(),
  name: ' دکمه ',
  subject: '00000000-0000-4000-8000-000000000001',
  baseline: 'ثبت‌نام',
  challenger: 'همین حالا ثبت‌نام کنید',
  weight: '30',
};

describe('experiment form', () => {
  it('builds a two-variant body with the baseline first', () => {
    expect(experimentBody(filled)).toEqual({
      name: 'دکمه',
      target: 'touchpoint_text',
      touchpoint_id: filled.subject,
      min_sample: 100,
      max_days: 14,
      significance: 0.05,
      variants: [
        { key: 'a', text: 'ثبت‌نام', weight: 30, baseline: true },
        { key: 'b', text: 'همین حالا ثبت‌نام کنید', weight: 70, baseline: false },
      ],
    });
    expect(experimentBody({ ...filled, target: 'form_cta' })).toMatchObject({
      lead_form_id: filled.subject,
    });
  });

  it('refuses missing or out-of-range values', () => {
    expect(experimentBody({ ...filled, challenger: ' ' })).toBeNull();
    expect(experimentBody({ ...filled, weight: '100' })).toBeNull();
    expect(experimentBody({ ...filled, min_sample: '5' })).toBeNull();
    expect(experimentBody({ ...filled, significance: '0.2' })).toBeNull();
  });

  it('says whether the result is final', () => {
    const base = { status: 'running', result: null } as unknown as Experiment;
    expect(stateOf(base)).toBe('collecting');
    expect(stateOf({ ...base, status: 'draft' })).toBe('draft');
    expect(stateOf({ ...base, status: 'stopped', result: {} as Experiment['result'] })).toBe(
      'final',
    );
    expect(percent(0.1234)).toBe(12.3);
    expect(percent(null)).toBeNull();
  });
});
