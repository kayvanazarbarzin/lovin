// Converting a lead into a deal (T-576): the form's starting values taken from the lead, the
// contact body made from the lead's own fields, and the outcome the server action reports. The
// API has no single "convert" call, so the action runs contact → deal → lead status in turn and
// says which steps happened.
import type { MessageKey } from '@lavin/i18n';
import type { DealEntry } from './deal-model.ts';
import type { Lead } from './lead-model.ts';
import { validInput, type RecordInput } from './model.ts';

/** The contact choice that makes a new contact from the lead. */
export const NEW_CONTACT = 'new';

export interface ConvertInput {
  leadId: string;
  /** The deal body without `lead_id`; with a new contact also without `contact_id`. */
  deal: Record<string, unknown>;
  newContact: boolean;
}

/** What became of the lead once its deal exists: someone else may have converted it meanwhile. */
export type LeadMark = 'marked' | 'unmarked' | 'converted_elsewhere';

export type ConvertResult =
  | { ok: true; dealId: string; lead: LeadMark }
  | { ok: false; status: number; code: string; contactId?: string };

export const CONVERT_PROBLEMS: Readonly<Record<string, MessageKey>> = {
  LEAD_CONVERTED: 'crm.lead.convert.already',
  VALIDATION_FAILED: 'crm.problem.invalid',
  UNKNOWN_PIPELINE: 'crm.deal.problem.pipeline',
  UNKNOWN_CONTACT: 'crm.deal.problem.contact',
  UNKNOWN_ACCOUNT: 'crm.deal.problem.account',
  UNKNOWN_LEAD: 'crm.lead.convert.gone',
};

/** The name a contact made from the lead gets: the person, else the company. */
export function contactName(lead: Lead): string {
  return (lead.full_name ?? '').trim() || (lead.company_name ?? '').trim();
}

/** The deal form's starting values: titled after the company (else the person), the lead's account. */
export function convertEntry(lead: Lead, newContact: boolean): DealEntry {
  return {
    title: ((lead.company_name ?? '').trim() || contactName(lead)).slice(0, 200),
    amount: '',
    contact_id: newContact ? NEW_CONTACT : '',
    account_id: lead.account_id ?? '',
    expected_close: '',
    forecast_category: '',
  };
}

/**
 * The contact body made from the lead: its name, phone and e-mail and the deal's account, each
 * kept only when the contact form would accept it. Null when the lead has no usable name.
 */
export function contactFromLead(lead: Lead, accountId?: string): RecordInput | null {
  const candidates: [string, string | undefined][] = [
    ['name', contactName(lead)],
    ['phone', lead.phone?.trim()],
    ['email', lead.email?.trim()],
    ['account_id', accountId],
  ];
  const body: RecordInput = Object.fromEntries(
    candidates.filter(
      (entry): entry is [string, string] =>
        Boolean(entry[1]) && validInput('contacts', { [entry[0]]: entry[1] }),
    ),
  );
  return body.name ? body : null;
}
