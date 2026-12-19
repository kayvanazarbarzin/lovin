'use server';
// BFF actions of a draft's publications (T-572): add a target to the open review, change or clear a
// scheduled target's own time (If-Match = publication version) and record a manual handoff's
// evidence. Shapes are checked here; the API decides permission, scope, times and states.
import type {
  EvidenceBody,
  Publication,
  TargetBody,
} from '../../../../features/content/publication-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/u;
const optional = (value: unknown, check: (text: string) => boolean) =>
  value === undefined || (typeof value === 'string' && check(value));

function validTarget(body: TargetBody) {
  const chatId = typeof body.chat_id === 'string' ? body.chat_id : '';
  return (
    UUID.test(body.account_id) &&
    chatId.length >= 1 &&
    chatId.length <= 64 &&
    optional(body.render_id, (id) => UUID.test(id)) &&
    optional(body.publish_at, (at) => ISO.test(at))
  );
}

export async function addPublication(
  draftId: string,
  body: TargetBody,
): Promise<Outcome<Publication>> {
  if (!UUID.test(draftId) || !validTarget(body)) return invalid;
  const { account_id, chat_id, render_id, publish_at } = body;
  return callApi(
    `/drafts/${draftId}/publications`,
    post({ account_id, chat_id, render_id, publish_at }),
  );
}

export async function retimePublication(
  id: string,
  version: number,
  publishAt: string | null,
): Promise<Outcome<Publication>> {
  if (!UUID.test(id) || !Number.isSafeInteger(version) || version < 1) return invalid;
  if (publishAt !== null && !ISO.test(publishAt)) return invalid;
  return callApi(`/publications/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'if-match': `"${version}"` },
    body: JSON.stringify({ publish_at: publishAt }),
  });
}

export async function recordEvidence(
  id: string,
  body: EvidenceBody,
): Promise<Outcome<Publication>> {
  const url = optional(body.url, (link) => link.startsWith('https://') && link.length <= 2000);
  const file = optional(body.attachment_id, (fileId) => UUID.test(fileId));
  if (!UUID.test(id) || !url || !file || (!body.url && !body.attachment_id)) return invalid;
  return callApi(
    `/publications/${id}/evidence`,
    post({ url: body.url, attachment_id: body.attachment_id }),
  );
}
