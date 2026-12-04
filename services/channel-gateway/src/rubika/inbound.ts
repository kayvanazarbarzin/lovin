// Rubika inbound (ADR-005 §Channel 3): Rubika documents no webhook signature, so nothing here claims
// to verify one. Protection is the secret path alias, the account's optional source allowlist (checked
// in SQL by the webhook) and a replay window: a webhook update whose message time is outside
// ±REPLAY_WINDOW_S is ignored. Duplicates inside the window hit the unique external id → one row.
// Polling skips the window (its cursor already orders delivery; old messages after downtime are real).
import type { InboundMessage } from '../inbound.ts';
import { rubikaUpdateSchema, type RubikaUpdate } from './api.ts';

export const REPLAY_WINDOW_S = 300;

/** Webhook body `{ update }` (ReceiveUpdate endpoint) → the update, or null when malformed. */
export function parseWebhookBody(raw: unknown): RubikaUpdate | null {
  const update = rubikaUpdateSchema.safeParse((raw as { update?: unknown } | null)?.update);
  return update.success ? update.data : null;
}

/** A NewMessage update → InboundMessage; other update types → null. */
export function fromRubikaUpdate(update: RubikaUpdate): InboundMessage | null {
  const message = update.new_message;
  if (update.type !== 'NewMessage' || !message) return null;
  return {
    chatId: update.chat_id,
    externalId: `${update.chat_id}:${message.message_id}`,
    senderId: message.sender_id ?? null,
    text: message.text ?? null,
    attachments: [],
    date: Number(message.time),
  };
}

export function insideReplayWindow(message: InboundMessage, nowMs = Date.now()): boolean {
  return Math.abs(nowMs / 1000 - message.date) <= REPLAY_WINDOW_S;
}
