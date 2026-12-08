'use server';
// BFF action of the brief list (T-313): create a brief for a brand; the API decides the scope.
import {
  BRIEF_FIELDS,
  briefInput,
  type Brief,
  type BriefForm,
} from '../../../../features/content/idea-model.ts';
import { callApi, post, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

export async function submitBrief(form: BriefForm): Promise<Outcome<Brief>> {
  if (!BRIEF_FIELDS.every((field) => typeof form[field] === 'string')) return invalid;
  const parsed = briefInput(form);
  if (!parsed.ok) return invalid;
  return callApi('/briefs', post(parsed.value));
}
