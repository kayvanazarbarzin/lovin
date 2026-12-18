# PoC T-022: Bale bot connector

**Date:** 2026-11-27 · **Task:** T-022 · **Refs:** ADR-005 §Channel 1–4, PRD AT-03 · **Result:** AT-03 PASS (re-run 2026-12-18). Real service, 2026-12-18: `getMe`, `getWebhookInfo`, `sendMessage` and `sendDocument` verified. Webhook delivery with `secret_token` is not verified, because it needs a public HTTPS URL.

## What was built (`services/channel-gateway`)

- **`bot-api.ts`** (first `bale.ts`; shared with Telegram since T-203): Bot API client for `https://tapi.bale.ai/bot<token>/<method>`, covering `getMe`, `setWebhook` (with `secret_token`), `getWebhookInfo`, `deleteWebhook`, `sendMessage` and `sendDocument`/`sendPhoto`. Every URL contains the token, so URLs and raw errors are never logged or returned. A `BotApiError` carries only the method name and Bale's `description`.
- **`webhook.ts`**, route `POST /api/v1/channels/bale/webhook/{alias}`. The steps run in this order:
  1. Find the active account by its random 32-byte path alias and provider.
  2. Compare `X-Telegram-Bot-Api-Secret-Token` in constant time, before the body is parsed. The expected value comes from `conf.secret_ref` through the KEK, as in T-015.
  3. Validate the body with Zod. The body limit is 256 KiB.
  4. Store it idempotently.
  5. Answer 200.

  An unknown alias gets 404 and a wrong or missing secret gets 401. Neither response says which part was wrong.
- **`inbound.ts`**: one transaction that upserts `chnl.conversation` and inserts `chnl.message`. The insert uses `ON CONFLICT … WHERE direction = 'in' DO NOTHING` on the unique index `(tenant_id, account_id, external_message_id)`, where the external id is `chat_id:message_id`. `message.received.v1` goes to the outbox only when the insert happened.
- **`outbound.ts`**: writes the message row (key `(conversation_id, client_msg_id)`) and a `queued` receipt before calling Bale. A retry with the same key never calls Bale again. The result becomes a real receipt: `sent` with Bale's `message_id`, or `failed` with Bale's description.
- **`bot-check-cli.ts`** (`pnpm --filter @lavin/channel-gateway bot:check bale`): the real capability check. It runs `getMe`, `getWebhookInfo`, then `setWebhook` with a secret token and `deleteWebhook` (only if `BALE_TEST_WEBHOOK_URL` is set), then `sendMessage` and `sendDocument` (only if `BALE_TEST_CHAT_ID` is set). It prints verified or failed per capability and never prints the token.

## Measurements

The test is `services/channel-gateway/src/bale.integration.test.ts`, run on PostgreSQL 16 in Testcontainers: 4/4 on 2026-11-27 (the table below). Re-run 2026-12-18: `bale.integration` 6/6 and `bale-media.integration` 4/4. The unit tests pass 2/2.

| Scenario | Result |
|---|---|
| **AT-03**: 10 identical webhooks in parallel (same `chat_id:message_id`) | 10 × HTTP 200; exactly one is not marked duplicate. Stored: **1 message, 1 conversation, 1 `message.received.v1`** |
| Unknown alias, wrong secret, missing secret | 404, 401, 401; nothing stored |
| Malformed JSON, invalid schema | 400, 400; a non-message update returns 200 and is ignored |
| Latency of 30 sequential webhooks (each in its own transaction) | p50 8.7 ms, **p95 10.8 ms** (ADR target < 100 ms) |
| Outbound text sent twice with the same `client_msg_id` | One Bot API call; receipts `queued` then `sent` with provider ref |
| Outbound text to a chat that blocked the bot | Receipt `failed` with Bale's description; the token appears nowhere |

Outbound tests use a local stand-in for the Bot API, which answers like Bale: success, or `ok:false` with a description. The real check below confirmed `sendMessage` and `sendDocument` on Bale itself.

## Capabilities on the real service (checked 2026-12-18)

The owner made a test bot with Bale's `@botfather`, then sent `/start` to it from a private chat. The token and chat id are in the local `.env` only. Output of `pnpm --filter @lavin/channel-gateway bot:check bale` (bot id left out):

```
bale
connect (getMe)                      verified: bot id …
webhook (getWebhookInfo)             verified: url set: false
text (sendMessage)                   verified: message_id 3
media (sendDocument)                 verified: message_id 4
```

| Capability | Status |
|---|---|
| `getMe` (token valid) | verified 2026-12-18 |
| `getWebhookInfo` | verified 2026-12-18 (no webhook set) |
| `sendMessage` text + `message_id` returned | verified 2026-12-18 |
| `sendDocument` file + `message_id` returned | verified 2026-12-18 |
| Inbound updates | seen 2026-12-18 through `getUpdates`: the owner's `/start` arrived from one private chat. It was called by hand only to find the chat id; Lavin receives by webhook |
| `setWebhook` honours `secret_token` (header on deliveries) | **not verified**: needs a public HTTPS webhook URL (`BALE_TEST_WEBHOOK_URL`). Until then the secret path alone protects the route (as ADR-005 plans for Rubika) and the capability stays off in `chnl.account.capabilities` (ADR-005 §Channel 6) |
| Channel posts, edits | out of scope for this PoC (AT-04) |

## Notes for F3

- The async processing step (NATS consumer → identity resolution → inbox) and the outbox-driven sender (`message.send.requested`) are not built yet. This PoC proves the ingress and the idempotency keys they will rely on.
- If a send times out after Bale accepted it, the message stays `queued` and is not sent again automatically. F3 needs a reconciliation or manual-resend rule (AT-13).
