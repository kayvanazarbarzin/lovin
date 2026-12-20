'use server';
// BFF action of the conversion page (T-576). It checks the whole deal body first, reads the lead
// again and refuses one already converted, then makes the contact (when asked), the deal naming
// the lead, and marks the lead converted. These are separate API calls, each checked by the API
// with the caller's own grants; the result says how far they got, so the page can tell the user.
// Only this action sends `lead_id`: the deal form's own `createDeal` refuses it.
import { validDealBody, type Deal } from '../../../../../../features/crm/deal-model.ts';
import {
  contactFromLead,
  type ConvertInput,
  type ConvertResult,
  type LeadMark,
} from '../../../../../../features/crm/lead-convert-model.ts';
import type { Lead } from '../../../../../../features/crm/lead-model.ts';
import { callApi, post, UUID } from '../../../../../../lib/api-call.ts';
import { createRecord } from '../../../actions.ts';
import { changeLead } from '../../actions.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

function validInput(input: ConvertInput): boolean {
  if (typeof input !== 'object' || input === null) return false;
  const deal: unknown = input.deal;
  if (typeof deal !== 'object' || deal === null || Array.isArray(deal)) return false;
  const body = deal as Record<string, unknown>;
  const title = body['title'];
  return (
    typeof input.leadId === 'string' &&
    UUID.test(input.leadId) &&
    typeof input.newContact === 'boolean' &&
    validDealBody(body, true) &&
    typeof title === 'string' &&
    title.trim() !== '' &&
    !(input.newContact && 'contact_id' in body)
  );
}

/** The contact to link: a new one made from the lead, or whatever the form picked (maybe none). */
async function contactFor(lead: Lead, input: ConvertInput) {
  const picked = input.deal['contact_id'];
  if (!input.newContact) return { ok: true as const, id: typeof picked === 'string' ? picked : '' };
  const account = input.deal['account_id'];
  const body = contactFromLead(lead, typeof account === 'string' ? account : undefined);
  if (!body) return invalid;
  const made = await createRecord('contacts', body);
  return made.ok ? { ok: true as const, id: made.value.id } : made;
}

/** Marks the lead converted; when that fails, says whether someone else converted it meanwhile. */
async function markConverted(lead: Lead): Promise<LeadMark> {
  const change = { kind: 'status', status: 'converted' } as const;
  const marked = await changeLead({ id: lead.id, version: lead.version }, change);
  if (marked.ok) return 'marked';
  const now = await callApi<Lead>(`/leads/${lead.id}`);
  return now.ok && now.value.status === 'converted' ? 'converted_elsewhere' : 'unmarked';
}

export async function convertLead(input: ConvertInput): Promise<ConvertResult> {
  if (!validInput(input)) return invalid;
  const lead = await callApi<Lead>(`/leads/${input.leadId}`);
  if (!lead.ok) return lead;
  if (lead.value.status === 'converted') return { ok: false, status: 409, code: 'LEAD_CONVERTED' };
  const contact = await contactFor(lead.value, input);
  if (!contact.ok) return contact;
  const link = contact.id ? { contact_id: contact.id } : {};
  const deal = await callApi<Deal>(
    '/deals',
    post({ ...input.deal, ...link, lead_id: input.leadId }),
  );
  // A contact made here stays; the page picks it, so trying again does not make a second one.
  if (!deal.ok) return input.newContact ? { ...deal, contactId: contact.id } : deal;
  return { ok: true, dealId: deal.value.id, lead: await markConverted(lead.value) };
}
