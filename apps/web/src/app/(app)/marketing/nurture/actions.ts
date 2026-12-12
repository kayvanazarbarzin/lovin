'use server';
// BFF actions of the nurture pages (T-515): they check the shape and forward with the session's
// token; the API checks the unit, the steps (again) and the program's state.
import {
  stepsOf,
  type NurtureProgram,
  type StepRow,
} from '../../../../features/marketing/nurture-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

export interface ProgramForm {
  business_unit_id: string;
  name: string;
  topic: string;
}

export async function createNurtureProgram(
  form: ProgramForm,
  rows: StepRow[],
): Promise<Outcome<NurtureProgram>> {
  const steps = Array.isArray(rows) ? stepsOf(rows) : null;
  if (!steps?.ok || !UUID.test(form.business_unit_id) || !form.name?.trim()) return invalid;
  return callApi(
    '/marketing/nurture-programs',
    post({
      business_unit_id: form.business_unit_id,
      name: form.name.trim(),
      topic: form.topic?.trim() || null,
      steps: steps.steps,
    }),
  );
}

export async function publishNurtureVersion(
  id: string,
  rows: StepRow[],
): Promise<Outcome<NurtureProgram>> {
  const steps = Array.isArray(rows) ? stepsOf(rows) : null;
  if (!UUID.test(id) || !steps?.ok) return invalid;
  return callApi(`/marketing/nurture-programs/${id}/versions`, post({ steps: steps.steps }));
}

export async function setNurtureStatus(
  id: string,
  step: 'activate' | 'pause',
): Promise<Outcome<NurtureProgram>> {
  if (!UUID.test(id) || !['activate', 'pause'].includes(step)) return invalid;
  return callApi(`/marketing/nurture-programs/${id}/${step}`, post());
}
