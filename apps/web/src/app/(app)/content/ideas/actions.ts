'use server';
// BFF actions of the idea inbox (T-313): submit, archive under optimistic lock, and "idea → task".
// The API decides permission, unit/owner scope, duplicates and the content board.
import {
  IDEA_FIELDS,
  ideaInput,
  type Idea,
  type IdeaForm,
} from '../../../../features/content/idea-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

export async function submitIdea(form: IdeaForm): Promise<Outcome<Idea>> {
  if (!IDEA_FIELDS.every((field) => typeof form[field] === 'string')) return invalid;
  const parsed = ideaInput(form);
  if (!parsed.ok) return invalid;
  return callApi('/ideas', post(parsed.value));
}

export async function archiveIdea(id: string, version: number): Promise<Outcome<Idea>> {
  if (!UUID.test(id) || !Number.isSafeInteger(version)) return invalid;
  return callApi(`/ideas/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'if-match': `"${version}"` },
    body: JSON.stringify({ status: 'archived' }),
  });
}

export async function ideaToTask(id: string): Promise<Outcome<Idea>> {
  if (!UUID.test(id)) return invalid;
  return callApi(`/ideas/${id}/task`, post());
}
