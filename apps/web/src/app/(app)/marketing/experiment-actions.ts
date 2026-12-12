'use server';
// BFF actions of the campaign page's A/B experiments (T-511): they check the shape and forward
// with the session's token; the API decides scope, state and the stopping rule.
import {
  experimentBody,
  type Experiment,
  type ExperimentForm,
} from '../../../features/marketing/experiment-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

export async function createExperiment(
  campaignId: string,
  form: ExperimentForm,
): Promise<Outcome<Experiment>> {
  if (!UUID.test(campaignId) || typeof form !== 'object' || form === null) return invalid;
  const body = experimentBody(form);
  return body ? callApi(`/campaigns/${campaignId}/experiments`, post(body)) : invalid;
}

export async function stepExperiment(
  id: string,
  step: 'start' | 'stop',
): Promise<Outcome<Experiment>> {
  if (!UUID.test(id) || !['start', 'stop'].includes(step)) return invalid;
  return callApi(`/experiments/${id}/${step}`, post());
}
