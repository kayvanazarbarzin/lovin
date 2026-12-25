'use server';
// BFF actions of the broadcast pages (T-614): they check the shape and forward with the session's
// token; the API decides the audience's scope, the account and who may approve.
import {
  draftBody,
  draftProblem,
  MAX_PICKED,
  MAX_SUBJECT,
  MAX_TEXT,
  type Broadcast,
  type DraftForm,
} from '../../../features/broadcasts/broadcast-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

function isDraft(form: DraftForm): boolean {
  const { accountId, audience, contactIds, segmentVersionId, subject, text } = form;
  if (![accountId, segmentVersionId, subject, text].every((value) => typeof value === 'string'))
    return false;
  if (!Array.isArray(contactIds) || contactIds.length > MAX_PICKED) return false;
  const ids = audience === 'segment' ? [segmentVersionId] : contactIds;
  if (![accountId, ...ids].every((id) => typeof id === 'string' && UUID.test(id))) return false;
  if (subject.length > MAX_SUBJECT || text.length > MAX_TEXT) return false;
  // Whether the account is an email one, and so needs a subject, is the API's to say.
  return draftProblem(form, 'any') === null;
}

/** The CRM references of the picked contacts, each read in the caller's own scope. */
async function contactRefs(ids: string[]): Promise<Outcome<string[]>> {
  const found = await Promise.all(ids.map((id) => callApi<{ crm_ref: string }>(`/contacts/${id}`)));
  const refs: string[] = [];
  for (const contact of found) {
    if (!contact.ok)
      return contact.status === 404 ? { ...contact, code: 'CONTACT_NOT_FOUND' } : contact;
    refs.push(contact.value.crm_ref);
  }
  return { ok: true, value: refs };
}

export async function createBroadcast(form: DraftForm): Promise<Outcome<Broadcast>> {
  if (!isDraft(form)) return invalid;
  const refs = await contactRefs(form.audience === 'contacts' ? form.contactIds : []);
  return refs.ok ? callApi('/channels/broadcasts', post(draftBody(form, refs.value))) : refs;
}

export async function approveBroadcast(id: string): Promise<Outcome<Broadcast>> {
  return UUID.test(id) ? callApi(`/channels/broadcasts/${id}/approve`, post()) : invalid;
}
