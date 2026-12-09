// Outbound email (ADR-005 §Channel 4): only from the outbox event `message.send.requested.v1`.
// The message row + `queued` receipt are committed under (conversation, client_msg_id) before SMTP is
// called, so a duplicate request never mails twice; only a request whose last attempt `failed` is sent
// again (the consumer retries by throwing). Marketing mail needs a granted consent for the address,
// carries a signed unsubscribe link (body + RFC 8058 List-Unsubscribe) and is otherwise `suppressed`.
import type { EventHandler } from '@lavin/events';
import { t } from '@lavin/i18n';
import { readIntegrationEndpoints, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  EmailAccountError,
  loadEmailAccount,
  normalizeAddress,
  type EmailAccount,
} from './account.ts';
import { claimOutbound, receipt } from '../claim.ts';
import { capabilityRefusal, type OutboundText } from '../connector.ts';
import { emailConnector, type MailSender } from './connector.ts';
import { marketingAllowed, unsubscribeUrl } from './unsubscribe.ts';
import { admitSend, type ChannelThrottle, type Permit } from '../throttle.ts';

export const SEND_REQUESTED_EVENT = 'message.send.requested.v1';

export const emailSendSchema = z.object({
  channel: z.literal('email'),
  account_id: z.uuid(),
  to: z.email(),
  subject: z.string().min(1).max(998),
  text: z.string().min(1).max(100_000),
  purpose: z.enum(['marketing', 'service']),
  /** Caller-chosen idempotency key. */
  client_msg_id: z.uuid(),
});
export type EmailSend = z.infer<typeof emailSendSchema>;

export interface EmailSendDeps {
  pool: Pool;
  kek: Kek;
  /** Public base URL of the channel ingress, used in unsubscribe links; the active
   * `ops.public_base_url` wins (T-350). */
  publicUrl: string;
  sender?: MailSender;
  /** Valkey rate limit + circuit breaker (T-212); without it sends are not throttled. */
  throttle?: ChannelThrottle;
}

function compose(account: EmailAccount, request: EmailSend, publicUrl: string): OutboundText {
  const mail = { to: request.to, subject: request.subject, text: request.text };
  if (request.purpose !== 'marketing') return mail;
  const url = unsubscribeUrl(publicUrl, account, request.to);
  return {
    ...mail,
    text: `${request.text}

--
${t('email.unsubscribe.footer', { url })}`,
    headers: { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    unsubscribeUrl: url,
  };
}

export type EmailSendResult = 'sent' | 'duplicate' | 'suppressed' | 'unsupported';

async function sendClaimed(
  deps: EmailSendDeps,
  claimed: { account: EmailAccount; request: EmailSend; messageId: string; permit: Permit },
): Promise<EmailSendResult> {
  const { account, request, messageId, permit } = claimed;
  const connector = emailConnector(account, deps.sender);
  const refused = capabilityRefusal(connector, account.capabilities, 'text');
  if (refused) {
    await receipt(deps.pool, messageId, { status: 'unsupported', error: refused });
    return 'unsupported';
  }
  if (
    request.purpose === 'marketing' &&
    !(await marketingAllowed(deps.pool, account.tenantId, request.to))
  ) {
    await receipt(deps.pool, messageId, { status: 'suppressed', error: 'no marketing consent' });
    return 'suppressed';
  }
  try {
    const base = (await readIntegrationEndpoints(deps.pool)).publicBaseUrl ?? deps.publicUrl;
    const { providerRef } = await connector.sendText(compose(account, request, base));
    await receipt(deps.pool, messageId, { status: 'sent', providerRef });
    await permit.succeeded();
    return 'sent';
  } catch (error) {
    // SMTP errors carry the server reply, never our credentials.
    await receipt(deps.pool, messageId, { status: 'failed', error: (error as Error).message });
    throw await permit.failed(error);
  }
}

export async function sendEmail(deps: EmailSendDeps, request: EmailSend): Promise<EmailSendResult> {
  const account = await loadEmailAccount(deps.pool, deps.kek, { id: request.account_id });
  if (!account) throw new EmailAccountError('email account not found or not active');
  // Before the claim: a deferred request must still find no `queued` receipt when it comes back.
  const permit = await admitSend(deps.throttle, deps.pool, {
    tenantId: account.tenantId,
    provider: 'email',
    accountId: account.id,
  });
  try {
    const { messageId, send } = await claimOutbound(deps.pool, {
      tenantId: account.tenantId,
      accountId: account.id,
      externalChatId: normalizeAddress(request.to),
      clientMsgId: request.client_msg_id,
      subject: request.subject,
      text: request.text,
    });
    if (!send) return 'duplicate';
    return await sendClaimed(deps, { account, request, messageId, permit });
  } finally {
    await permit.release();
  }
}

/** Consumer handler; requests for other channels are left to their drivers. */
export function emailSendHandler(deps: EmailSendDeps): EventHandler {
  return async (event) => {
    if ((event.payload as { channel?: unknown }).channel !== 'email') return;
    await sendEmail(deps, emailSendSchema.parse(event.payload));
  };
}
