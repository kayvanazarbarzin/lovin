// notification.requested.v1 → one notification per recipient and enabled channel (E09.F3, T-122).
// Exactly once per channel: the consumer's inbox row and the unique (request event, user, channel)
// key both drop duplicates, and only a newly inserted email/Bale row writes its
// message.send.requested.v1 (client_msg_id = notification id, so the gateway sends it once).
// Each channel is then retried by its own gateway consumer, never by this one.
import { createEvent, writeOutbox, type EventEnvelope, type EventHandler } from '@lavin/events';
import { resolveLocale } from '@lavin/i18n';
import { activeValues, NOTIFY_BALE_ACCOUNT, NOTIFY_EMAIL_ACCOUNT } from '@lavin/settings';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { recipientsOf, type Recipient } from './preferences.ts';
import { renderNotification, TEMPLATE_NAMES } from './templates.ts';

export const NOTIFICATION_REQUESTED = 'notification.requested.v1';
/** NOTIFY channel with the recipient's user id; wakes their in-app stream. */
export const NOTIFICATION_CHANNEL = 'chnl_notification';

/** Exactly one audience: a directory group (`to_group`) or users by id (`to_users`, T-117). */
const requestSchema = z
  .object({
    to_group: z.string().min(1).max(200).optional(),
    to_users: z.array(z.uuid()).min(1).max(50).optional(),
    template: z.enum(TEMPLATE_NAMES),
    case_id: z.uuid().optional(),
    task_id: z.uuid().optional(),
    draft_id: z.uuid().optional(),
    document_id: z.uuid().optional(),
    reason: z.string().max(100).optional(),
  })
  .refine((request) => !request.to_group !== !request.to_users, 'one audience expected');
type Request = z.infer<typeof requestSchema>;
type Channel = 'in_app' | 'email' | 'bale';

interface Context {
  tx: ClientBase;
  event: EventEnvelope;
  request: Request;
  params: Record<string, string>;
  accounts: { email: string | null; bale: string | null };
  /** The tenant's `org.locale`, for recipients without a language of their own. */
  tenantLocale: unknown;
}

const TENANT_LOCALE = 'org.locale';

async function sendingAccounts(tx: ClientBase, tenantId: string) {
  const values = await activeValues(tx, tenantId, 'prod', [
    NOTIFY_EMAIL_ACCOUNT,
    NOTIFY_BALE_ACCOUNT,
    TENANT_LOCALE,
  ]);
  const account = (key: string) => {
    const parsed = z.uuid().safeParse(values.get(key)?.value);
    return parsed.success ? parsed.data : null;
  };
  return {
    accounts: { email: account(NOTIFY_EMAIL_ACCOUNT), bale: account(NOTIFY_BALE_ACCOUNT) },
    tenantLocale: values.get(TENANT_LOCALE)?.value,
  };
}

async function insertNotification(
  context: Context,
  input: { userId: string; channel: Channel; status: string; skipReason?: string },
): Promise<string | null> {
  const { rows } = await context.tx.query<{ id: string }>(
    `INSERT INTO chnl.notification
       (tenant_id, request_event_id, user_id, channel, template, params, status, skip_reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (request_event_id, user_id, channel) DO NOTHING RETURNING id`,
    [
      context.event.tenant_id,
      context.event.event_id,
      input.userId,
      input.channel,
      context.request.template,
      context.params,
      input.status,
      input.skipReason ?? null,
    ],
  );
  return rows[0]?.id ?? null;
}

async function requestSend(context: Context, notificationId: string, payload: object) {
  const { event } = context;
  await writeOutbox(
    context.tx,
    createEvent({
      tenant_id: event.tenant_id,
      event_type: 'message.send.requested.v1',
      schema_version: 1,
      aggregate_type: 'notification',
      aggregate_id: notificationId,
      aggregate_version: 1,
      correlation_id: event.correlation_id,
      causation_id: event.event_id,
      actor: { type: 'system', id: 'notify' },
      payload: { ...payload, client_msg_id: notificationId },
    }),
  );
}

/** Email or Bale: skipped (visible) without an address or sending account, else handed over. */
async function external(context: Context, recipient: Recipient, channel: 'email' | 'bale') {
  const address = channel === 'email' ? recipient.email : recipient.baleChatId;
  const account = context.accounts[channel];
  const userId = recipient.userId;
  if (!address || !account) {
    const skipReason = address ? 'no_account' : 'no_address';
    await insertNotification(context, { userId, channel, status: 'skipped', skipReason });
    return;
  }
  const id = await insertNotification(context, { userId, channel, status: 'requested' });
  if (!id) return;
  const locale = resolveLocale(recipient.uiLocale, context.tenantLocale);
  const { subject, text } = renderNotification(context.request.template, context.params, locale);
  const target =
    channel === 'email'
      ? { channel, account_id: account, to: address, subject, text, purpose: 'service' }
      : { channel, account_id: account, chat_id: address, text };
  await requestSend(context, id, target);
}

async function notifyRecipient(context: Context, recipient: Recipient) {
  const { channels, userId } = recipient;
  if (channels.in_app) {
    const id = await insertNotification(context, {
      userId,
      channel: 'in_app',
      status: 'delivered',
    });
    if (id) await context.tx.query('SELECT pg_notify($1, $2)', [NOTIFICATION_CHANNEL, userId]);
  }
  if (channels.email) await external(context, recipient, 'email');
  if (channels.bale) await external(context, recipient, 'bale');
}

export function notificationFanout(): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== NOTIFICATION_REQUESTED) return;
    const request = requestSchema.parse(event.payload);
    const params = {
      ...(request.case_id ? { case_id: request.case_id } : {}),
      ...(request.task_id ? { task_id: request.task_id } : {}),
      ...(request.draft_id ? { draft_id: request.draft_id } : {}),
      ...(request.document_id ? { document_id: request.document_id } : {}),
    };
    const audience = request.to_users
      ? { userIds: [...new Set(request.to_users)] }
      : { group: request.to_group ?? '' };
    const sending = await sendingAccounts(tx, event.tenant_id);
    const context = { tx, event, request, params, ...sending };
    for (const recipient of await recipientsOf(tx, event.tenant_id, audience))
      await notifyRecipient(context, recipient);
  };
}
