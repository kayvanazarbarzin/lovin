# PoC T-022: Bale bot connector

**Date:** 2026-11-27 · **Task:** T-022 · **Refs:** ADR-005 §Channel 1–4, PRD AT-03 · **Result:** AT-03 PASS. The real-service capability check is **pending a bot token from the owner**.

## What was built (`services/channel-gateway`)

- **`bale.ts`**: Bot API client for `https://tapi.bale.ai/bot<token>/<method>`, covering `getMe`, `setWebhook` (with `secret_token`), `getWebhookInfo`, `deleteWebhook` and `sendMessage`. Every URL contains the token, so URLs and raw errors are never logged or returned. A `BaleError` carries only the method name and Bale's `description`.
- **`webhook.ts`**, route `POST /api/v1/channels/bale/webhook/{alias}`. The steps run in this order:
  1. Find the active account by its random 32-byte path alias and provider.
  2. Compare `X-Telegram-Bot-Api-Secret-Token` in constant time, before the body is parsed. The expected value comes from `conf.secret_ref` through the KEK, as in T-015.
  3. Validate the body with Zod. The body limit is 256 KiB.
  4. Store it idempotently.
  5. Answer 200.

  An unknown alias gets 404 and a wrong or missing secret gets 401. Neither response says which part was wrong.
- **`inbound.ts`**: one transaction that upserts `chnl.conversation` and inserts `chnl.message`. The insert uses `ON CONFLICT … WHERE direction = 'in' DO NOTHING` on the unique index `(tenant_id, account_id, external_message_id)`, where the external id is `chat_id:message_id`. `message.received.v1` goes to the outbox only when the insert happened.
- **`outbound.ts`**: writes the message row (key `(conversation_id, client_msg_id)`) and a `queued` receipt before calling Bale. A retry with the same key never calls Bale again. The result becomes a real receipt: `sent` with Bale's `message_id`, or `failed` with Bale's description.
- **`bot-check-cli.ts`** (`pnpm --filter @lavin/channel-gateway bot:check bale`): the real capability check. It runs `getMe`, `getWebhookInfo`, then `setWebhook` with a secret token and `deleteWebhook` (only if `BALE_TEST_WEBHOOK_URL` is set), then `sendMessage` (only if `BALE_TEST_CHAT_ID` is set). It prints verified or failed per capability and never prints the token.

## Measurements

The test is `services/channel-gateway/src/bale.integration.test.ts`, run on PostgreSQL 16 in Testcontainers: 4/4. The unit tests pass 2/2.

| Scenario | Result |
|---|---|
| **AT-03**: 10 identical webhooks in parallel (same `chat_id:message_id`) | 10 × HTTP 200; exactly one is not marked duplicate. Stored: **1 message, 1 conversation, 1 `message.received.v1`** |
| Unknown alias, wrong secret, missing secret | 404, 401, 401; nothing stored |
| Malformed JSON, invalid schema | 400, 400; a non-message update returns 200 and is ignored |
| Latency of 30 sequential webhooks (each in its own transaction) | p50 8.7 ms, **p95 10.8 ms** (ADR target < 100 ms) |
| Outbound text sent twice with the same `client_msg_id` | One Bot API call; receipts `queued` then `sent` with provider ref |
| Outbound text to a chat that blocked the bot | Receipt `failed` with Bale's description; the token appears nowhere |

Outbound tests use a local stand-in for the Bot API, which answers like Bale: success, or `ok:false` with a description. Whether Bale itself behaves this way is what the real check below must confirm.

## Capabilities on the real service: not verified yet

| Capability | Status |
|---|---|
| `getMe` (token valid) | pending: needs `BALE_TEST_BOT_TOKEN` |
| `setWebhook` honours `secret_token` (header on deliveries) | pending: needs a public HTTPS webhook URL. If Bale ignores the header, the secret path alone protects the route (as ADR-005 plans for Rubika) |
| `sendMessage` text + `message_id` returned | pending: needs `BALE_TEST_CHAT_ID` |
| Channel posts, media, edits | out of scope for this PoC (AT-04 in F3) |

**To finish:** put `BALE_TEST_BOT_TOKEN` (and optionally `BALE_TEST_CHAT_ID` and `BALE_TEST_WEBHOOK_URL`) into the local `.env`, then run `pnpm --filter @lavin/channel-gateway bot:check bale`. Paste the printed table here. Until a capability is verified it stays off in `chnl.account.capabilities` (ADR-005 §Channel 6).

## Notes for F3

- The async processing step (NATS consumer → identity resolution → inbox) and the outbox-driven sender (`message.send.requested`) are not built yet. This PoC proves the ingress and the idempotency keys they will rely on.
- If a send times out after Bale accepted it, the message stays `queued` and is not sent again automatically. F3 needs a reconciliation or manual-resend rule (AT-13).
