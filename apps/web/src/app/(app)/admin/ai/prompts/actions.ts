'use server';
// BFF actions of the prompt registry page (T-310). The API decides permission, state and the
// second-approver rule; these check the shape and forward with the session's token.
import {
  MODEL_REFS,
  PROMPT_KEY,
  type ModelRef,
  type PromptDetail,
} from '../../../../../features/ai/prompt-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../../lib/api-call.ts';

type Draft = { body: string; model_ref: ModelRef };
const MAX_BODY = 50_000;
const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
const validDraft = (draft: Draft) =>
  draft.body.trim().length > 0 &&
  draft.body.length <= MAX_BODY &&
  MODEL_REFS.includes(draft.model_ref);

export async function createDraft(input: Draft & { key: string }): Promise<Outcome<PromptDetail>> {
  if (!PROMPT_KEY.test(input.key) || !validDraft(input)) return invalid;
  return callApi(
    '/ai/prompts',
    post({ key: input.key, body: input.body, model_ref: input.model_ref }),
  );
}

export async function saveDraft(id: string, draft: Draft): Promise<Outcome<PromptDetail>> {
  if (!UUID.test(id) || !validDraft(draft)) return invalid;
  return callApi(`/ai/prompts/${id}`, {
    ...post({ body: draft.body, model_ref: draft.model_ref }),
    method: 'PATCH',
  });
}

export async function deleteDraft(id: string): Promise<Outcome<unknown>> {
  if (!UUID.test(id)) return invalid;
  return callApi(`/ai/prompts/${id}`, { method: 'DELETE' });
}

export async function changeStatus(
  id: string,
  step: 'submit' | 'activate' | 'rollback',
): Promise<Outcome<PromptDetail>> {
  if (!UUID.test(id) || !['submit', 'activate', 'rollback'].includes(step)) return invalid;
  return callApi(`/ai/prompts/${id}/${step}`, post());
}
