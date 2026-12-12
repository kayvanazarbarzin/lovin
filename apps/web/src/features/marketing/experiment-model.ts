// A/B experiments on the campaign page (T-511 over T-510): the API's experiment, the create form
// (two variants: the baseline a and the challenger b) and the state the page shows — draft,
// collecting ("not significant yet": no result before every arm has its sample) or final.
export type Target = 'touchpoint_text' | 'landing_headline' | 'form_cta';

export interface ExperimentVariant {
  key: string;
  text: string;
  weight: number;
  baseline: boolean;
  exposures: number;
  conversions: number;
  rate: number | null;
}

export interface Comparison {
  key: string;
  difference: number;
  ci_low: number;
  ci_high: number;
  p_value: number;
  significant: boolean;
}

export interface Experiment {
  id: string;
  name: string;
  target: Target;
  metric: 'click' | 'submission';
  min_sample: number;
  max_days: number;
  significance: number;
  status: 'draft' | 'running' | 'stopped';
  started_at: string | null;
  ends_at: string | null;
  stop_reason: 'sample_reached' | 'max_duration' | 'manual' | null;
  sample_reached: boolean;
  variants: ExperimentVariant[];
  result: {
    decision: 'winner' | 'no_winner';
    winner: string | null;
    reason: 'sample_reached' | 'max_duration' | 'manual';
    corrected_significance: number;
    comparisons: Comparison[];
  } | null;
}

export interface ExperimentForm {
  name: string;
  target: Target;
  subject: string;
  baseline: string;
  challenger: string;
  weight: string;
  min_sample: string;
  max_days: string;
  significance: string;
}

export const blankExperiment = (): ExperimentForm => ({
  name: '',
  target: 'touchpoint_text',
  subject: '',
  baseline: '',
  challenger: '',
  weight: '50',
  min_sample: '100',
  max_days: '14',
  significance: '0.05',
});

const whole = (value: string, min: number, max: number) => {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : null;
};

/** The API body of the form, or null when a value is missing or out of range. */
export function experimentBody(form: ExperimentForm) {
  const weight = whole(form.weight, 1, 99);
  const minSample = whole(form.min_sample, 10, 1_000_000);
  const maxDays = whole(form.max_days, 1, 180);
  const significance = [0.01, 0.05, 0.1].find((value) => String(value) === form.significance);
  const texts = [form.baseline.trim(), form.challenger.trim()];
  if (!form.name.trim() || !form.subject || texts.some((text) => !text)) return null;
  if (weight === null || minSample === null || maxDays === null || !significance) return null;
  const subject =
    form.target === 'touchpoint_text'
      ? { touchpoint_id: form.subject }
      : { lead_form_id: form.subject };
  return {
    name: form.name.trim(),
    target: form.target,
    ...subject,
    min_sample: minSample,
    max_days: maxDays,
    significance,
    variants: [
      { key: 'a', text: texts[0] as string, weight, baseline: true },
      { key: 'b', text: texts[1] as string, weight: 100 - weight, baseline: false },
    ],
  };
}

export type ExperimentState = 'draft' | 'collecting' | 'final';

export const stateOf = (experiment: Experiment): ExperimentState =>
  experiment.status === 'draft' ? 'draft' : experiment.result ? 'final' : 'collecting';

/** A rate or difference as a percentage with one decimal (LTR digits are the caller's choice). */
export const percent = (value: number | null) =>
  value === null ? null : Math.round(value * 1000) / 10;
