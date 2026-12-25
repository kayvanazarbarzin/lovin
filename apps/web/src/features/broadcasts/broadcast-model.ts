// Broadcasts in the web app (T-614 over T-211): the API's shape, what a new draft sends and what the
// outcome of an approved one says. Pure, unit-tested.
import type { MessageKey } from '@lavin/i18n';

export const SEND = 'channels.message.send';
export const APPROVE = 'channels.broadcast.approve';
/** Contacts picked by hand; a larger audience is a segment. */
export const MAX_PICKED = 50;
export const MAX_TEXT = 4096;
export const MAX_SUBJECT = 998;

export interface Broadcast {
  id: string;
  account_id: string;
  provider: string;
  status: 'draft' | 'approved';
  contact_count: number;
  segment_version_id: string | null;
  recipients: Record<string, number>;
  subject: string | null;
  text: string;
  created_by: string;
  created_by_name: string | null;
  created_at: string;
  approved_at: string | null;
}

export interface SendingAccount {
  id: string;
  display_name: string;
  provider: string;
}

export interface BroadcastPage {
  items: Broadcast[];
  next_cursor: string | null;
  /** Empty for a person who may only approve. */
  accounts: SendingAccount[];
}

export interface DraftForm {
  accountId: string;
  audience: 'contacts' | 'segment';
  /** Contact ids picked by hand. */
  contactIds: string[];
  segmentVersionId: string;
  subject: string;
  text: string;
}

/** What the form still misses, in the order of its fields; null when it can be sent. */
export function draftProblem(form: DraftForm, provider: string | undefined): MessageKey | null {
  if (!provider) return 'broadcast.missing.account';
  if (form.audience === 'segment' && !form.segmentVersionId) return 'broadcast.missing.segment';
  if (form.audience === 'contacts' && form.contactIds.length === 0)
    return 'broadcast.missing.contacts';
  if (provider === 'email' && !form.subject.trim()) return 'broadcast.missing.subject';
  return form.text.trim() ? null : 'broadcast.missing.text';
}

/** The API body; `contactRefs` are the CRM references of the picked contacts. */
export function draftBody(form: DraftForm, contactRefs: string[]) {
  const subject = form.subject.trim();
  return {
    account_id: form.accountId,
    ...(form.audience === 'segment'
      ? { segment_version_id: form.segmentVersionId }
      : { contact_ids: contactRefs }),
    ...(subject ? { subject } : {}),
    text: form.text.trim(),
  };
}

const OUTCOMES: Readonly<Record<string, MessageKey>> = {
  requested: 'broadcast.outcome.requested',
  no_consent: 'broadcast.outcome.no_consent',
  opted_out: 'broadcast.outcome.opted_out',
  no_address: 'broadcast.outcome.no_address',
  frequency_cap: 'broadcast.outcome.frequency_cap',
};

/** The outcomes with a recipient, those sent to first; a code the page does not know keeps its name. */
export function outcomes(recipients: Record<string, number>) {
  const known = Object.keys(OUTCOMES);
  const codes = [...known, ...Object.keys(recipients).filter((code) => !known.includes(code))];
  return codes.flatMap((code) => {
    const count = recipients[code] ?? 0;
    return count > 0 ? [{ code, label: OUTCOMES[code] ?? null, count }] : [];
  });
}

/** What the page offers this reader; the API decides again. */
export function approvalState(
  broadcast: Pick<Broadcast, 'status' | 'created_by'>,
  reader: { id: string | undefined; mayApprove: boolean },
): 'approved' | 'own' | 'approve' | 'waiting' {
  if (broadcast.status === 'approved') return 'approved';
  if (broadcast.created_by === reader.id) return 'own';
  return reader.mayApprove ? 'approve' : 'waiting';
}

/** One line for the list: the subject, else the start of the text. */
export function headline({ subject, text }: Pick<Broadcast, 'subject' | 'text'>) {
  const line = (subject ?? text).replace(/\s+/gu, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 80).trimEnd()}…` : line;
}
