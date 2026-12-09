'use server';
// BFF actions of the idea inbox (T-313): submit, archive under optimistic lock, "idea → task" and
// batch drafts for a campaign (T-323). The API decides permission, scope, duplicates and the board.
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

const FORMAT = /^[a-z_]{1,40}$/u;

/** Batch production (T-323): one draft per chosen idea for one campaign; the API checks scope. */
export async function draftsFromIdeas(input: {
  campaignId: string;
  format: string;
  ideaIds: string[];
}): Promise<Outcome<{ items: { id: string }[] }>> {
  const ids = input.ideaIds;
  const valid =
    UUID.test(input.campaignId) &&
    FORMAT.test(input.format) &&
    ids.length > 0 &&
    ids.length <= 50 &&
    ids.every((id) => UUID.test(id));
  if (!valid) return invalid;
  return callApi(
    '/drafts/batch',
    post({ campaign_id: input.campaignId, format: input.format, idea_ids: ids }),
  );
}
