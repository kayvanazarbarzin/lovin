// Identity resolution (T-207, ADR-005 §Channel 8): consumer of `message.received.v1`, run by apps/worker.
// The channel identity of a conversation (bot chat id, the email address, or for SMS the sender's
// number, T-531) is linked to one CRM contact only on an exact match: an active `cust.identity` row,
// or the contact's email / the phone the customer shared about themselves or sent the SMS from
// (E.164 or its national form) matching exactly one contact.
// Several matches are only suggestions for an agent; contacts are never merged here.
import { writeOutbox, type EventEnvelope, type EventHandler } from '@lavin/events';
import { nationalIranPhone, normalizeIranPhone } from '@lavin/i18n';
import type { ClientBase } from 'pg';
import { CONVERSATION_COLUMNS, conversationUpdated, type ConversationRow } from './routing.ts';

export const EXACT_CONFIDENCE = 0.95;
export const SUGGESTION_CONFIDENCE = 0.5;
const BOT_PROVIDERS = new Set(['bale', 'telegram', 'rubika']);

interface MessageContext {
  conversation_id: string;
  identity_id: string | null;
  external_chat_id: string;
  provider: string;
  attachments: { kind?: string; phone?: string; own?: boolean }[];
}

export interface ChannelIdentity {
  type: string;
  value: string;
}

const SMS_PROVIDERS = new Set(['kavenegar', 'sms_http']);

/** The identity a conversation's customer has on its channel; webchat visitors have none. */
export function channelIdentity(provider: string, externalChatId: string): ChannelIdentity | null {
  if (BOT_PROVIDERS.has(provider)) return { type: provider, value: externalChatId };
  if (provider === 'email') return { type: 'email', value: externalChatId.toLowerCase() };
  if (SMS_PROVIDERS.has(provider)) return { type: 'phone', value: externalChatId };
  return null;
}

async function messageContext(tx: ClientBase, event: EventEnvelope) {
  const { rows } = await tx.query<MessageContext>(
    `SELECT c.id AS conversation_id, c.identity_id, c.external_chat_id, a.provider, m.attachments
       FROM chnl.message m
       JOIN chnl.conversation c ON c.id = m.conversation_id
       JOIN chnl.account a ON a.id = c.account_id
      WHERE m.id = $1 AND m.tenant_id = $2
      FOR UPDATE OF c`,
    [event.aggregate_id, event.tenant_id],
  );
  return rows[0];
}

async function existingLinks(tx: ClientBase, tenantId: string, identity: ChannelIdentity) {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM cust.identity WHERE tenant_id = $1 AND identity_type = $2
        AND identity_value = $3 AND unlinked_at IS NULL`,
    [tenantId, identity.type, identity.value],
  );
  return rows;
}

const phoneForms = (phones: string[]) => [
  ...new Set(phones.flatMap((phone) => [phone, nationalIranPhone(phone)])),
];

/** Phone forms the customer shared about themselves (not forwarded contact cards). */
function sharedPhones(context: MessageContext): string[] {
  const phones = context.attachments
    .filter((item) => item.kind === 'contact' && item.own && typeof item.phone === 'string')
    .map((item) => normalizeIranPhone(item.phone ?? ''));
  return phoneForms(phones);
}

async function matchingContacts(
  tx: ClientBase,
  tenantId: string,
  probe: { phones: string[]; emails: string[] },
) {
  const { rows } = await tx.query<{ record_id: string }>(
    `SELECT record_id FROM sale.crm_record
      WHERE tenant_id = $1 AND entity = 'contact' AND NOT deleted
        AND (fields->>'phone' = ANY ($2) OR lower(fields->>'email') = ANY ($3))
      ORDER BY record_id LIMIT 10`,
    [tenantId, probe.phones, probe.emails],
  );
  return rows.map((row) => row.record_id);
}

async function setIdentity(tx: ClientBase, conversationId: string, identityId: string | null) {
  const { rows } = await tx.query<ConversationRow>(
    `UPDATE chnl.conversation SET identity_id = $2, version = version + 1 WHERE id = $1
      RETURNING ${CONVERSATION_COLUMNS}`,
    [conversationId, identityId],
  );
  const row = rows[0];
  if (!row) throw new Error(`conversation ${conversationId} vanished`);
  return row;
}

export interface LinkInput {
  tenantId: string;
  identity: ChannelIdentity;
  contactId: string;
  confidence: number;
  verification: 'unverified' | 'agent_confirmed';
  linkedBy: string;
}

/** Active `cust.identity` row for identity → contact (reused when it already exists). */
export async function linkIdentity(tx: ClientBase, input: LinkInput): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `WITH found AS (
       SELECT id FROM cust.identity WHERE tenant_id = $1 AND identity_type = $2
          AND identity_value = $3 AND crm_contact_id = $4 AND unlinked_at IS NULL),
     made AS (
       INSERT INTO cust.identity (tenant_id, crm_contact_id, identity_type, identity_value,
                                  confidence, verification, linked_by)
       SELECT $1, $4, $2, $3, $5, $6, $7 WHERE NOT EXISTS (SELECT 1 FROM found)
       RETURNING id)
     SELECT id FROM found UNION ALL SELECT id FROM made`,
    [
      input.tenantId,
      input.identity.type,
      input.identity.value,
      input.contactId,
      input.confidence,
      input.verification,
      input.linkedBy,
    ],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('identity link not stored');
  return id;
}

async function suggest(
  tx: ClientBase,
  input: { tenantId: string; conversationId: string; identity: ChannelIdentity },
  contacts: string[],
) {
  for (const contactId of contacts)
    await tx.query(
      `INSERT INTO cust.identity_suggestion (tenant_id, conversation_id, identity_type,
         identity_value, crm_contact_id, confidence, reason)
       VALUES ($1, $2, $3, $4, $5, $6, 'ambiguous_exact_match')
       ON CONFLICT (conversation_id, crm_contact_id) DO NOTHING`,
      [
        input.tenantId,
        input.conversationId,
        input.identity.type,
        input.identity.value,
        contactId,
        SUGGESTION_CONFIDENCE,
      ],
    );
}

/** Which contact (or contacts) the message points at, if any. */
async function resolveContacts(tx: ClientBase, tenantId: string, context: MessageContext) {
  const identity = channelIdentity(context.provider, context.external_chat_id);
  if (!identity) return null;
  const links = await existingLinks(tx, tenantId, identity);
  if (links.length === 1) return { identity, identityId: links[0]?.id ?? null, contacts: [] };
  const emails = identity.type === 'email' ? [identity.value] : [];
  const phones = identity.type === 'phone' ? phoneForms([identity.value]) : sharedPhones(context);
  if (!emails.length && !phones.length) return null;
  return {
    identity,
    identityId: null,
    contacts: await matchingContacts(tx, tenantId, { phones, emails }),
  };
}

export function identityResolver(): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== 'message.received.v1') return;
    const context = await messageContext(tx, event);
    if (!context || context.identity_id) return;
    const found = await resolveContacts(tx, event.tenant_id, context);
    if (!found) return;
    let identityId = found.identityId;
    const [only, ...others] = found.contacts;
    if (!identityId && only && !others.length)
      identityId = await linkIdentity(tx, {
        tenantId: event.tenant_id,
        identity: found.identity,
        contactId: only,
        confidence: EXACT_CONFIDENCE,
        verification: 'unverified',
        linkedBy: 'system:exact_match',
      });
    if (!identityId) {
      const target = { tenantId: event.tenant_id, conversationId: context.conversation_id };
      return suggest(tx, { ...target, identity: found.identity }, found.contacts);
    }
    const row = await setIdentity(tx, context.conversation_id, identityId);
    const detail = { change: 'identity_linked' as const, messageId: event.aggregate_id };
    await writeOutbox(tx, conversationUpdated(event, row, detail));
  };
}

export { setIdentity };
