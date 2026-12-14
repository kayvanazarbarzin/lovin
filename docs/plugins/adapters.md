# Plugin drivers for channels and PBX (adapters)

T-548, [ADR-012](../architecture/ADR-012-plugin-extensions.md) §2. For plugin authors. The full contract is [`docs/api/plugin-adapter.yaml`](../api/plugin-adapter.yaml).

## Declare

```json
"adapters": {
  "channel": { "capabilities": ["text", "media", "webhook"] },
  "pbx": { "capabilities": ["originate", "transfer", "hangup", "queue_status", "agent_state"] }
}
```

Declare any subset. Lavin calls only what is declared. Requests for anything else are refused in Lavin (`UNSUPPORTED_CAPABILITY` for a channel, `PBX_CAPABILITY_MISSING` for a PBX) and never reach your plugin. Your `GET /capabilities` answer must include everything you declared. If it does not, a PBX connection does not connect, and a channel account reads as down at its next health check.

A driver is off until:

- the plugin is enabled for the tenant,
- an admin creates a channel account or a PBX connection with your plugin as its driver, and
- its connection test passes.

## Set up (admin)

An admin with `channels.account.configure` or `cti.connection.configure` sets the driver up on `/admin/channels` or `/admin/cti` (T-552: provider or driver «افزونه», the plugin picked from the list, write-only secret fields, the webhook path and alias shown, the test result in Persian), or through the API (T-551):

- `GET /channels/plugin-drivers` and `GET /cti/plugin-drivers` list the plugins the admin may pick: enabled for the tenant, with that adapter in the signed manifest.
- **Channel account:** `POST /channels/accounts` with `provider: "plugin"`, `plugin_id` and `credentials: {signing_secret, webhook_secret}`.
  - The signing secret signs Lavin's calls to you. The webhook secret checks your inbound posts.
  - The admin enters both and gives you the same values.
  - The account answers with `webhook_path`, `/api/v1/channels/plugin/webhook/<alias>`; its last segment is the alias you post to.
- **PBX connection:** `POST /cti/connections` with `driver: "plugin"`, `plugin_id`, `name`, `events_secret` and, for call control, `control_secret`.
  - An edit (`PUT /cti/connections/{id}`) also carries `driver: "plugin"`. Any setting it leaves out (time zone, contexts, secrets) keeps the active one.
- Each secret is 32–256 printable ASCII characters without spaces. Lavin never shows a secret again.
- Refused with 422:
  - `PLUGIN_NOT_FOUND` — the plugin is not installed.
  - `PLUGIN_NOT_ENABLED` — the plugin is not enabled for the tenant.
  - `PLUGIN_ADAPTER_MISSING` — the manifest does not declare that adapter.
- **Test:** `POST /channels/accounts/{id}/test` or `POST /cti/connections/{id}/test` calls your `GET /health`, then `GET /capabilities`, signed with the new version's signing or events secret.
  - Pass: the version becomes active, with the capabilities that both your manifest declares and your answer offers.
  - The PBX test signs with the events secret only. Lavin first uses the control secret when it places or ends a call, so a wrong control secret shows up there, not in the test.
  - Fail: the version stays pending, and the admin can test again once you are up. The checks are `plugin.health` and `plugin.capabilities`, each with a fixed detail: `unreachable`, `refused` (401/403, e.g. a different secret), `failed` (another error status), `invalid` (not the contract's JSON), `down` (`up: false`), or `missing:<names>`.
- **New versions:** the signing, events and control secrets change through a new version, which takes effect only after its test passes. The channel webhook secret is not versioned: a new value applies at once, because Lavin cannot test your posts to it. The old value is refused from then on, and the audit log records the change as a secret rotation.

When the plugin is disabled, Lavin stops sending, health checks and event reads for the account at once. Its webhooks then answer 404.

## Serve

- Serve the adapter routes on port `8081` of your container. `LAVIN_ADAPTER_PORT` is set when the manifest declares adapters.
- Lavin reaches you only through your own proxy, at `/adapter/v1/<account>/...`. Other paths on that port are refused.
- `<account>` is the channel account id or the PBX connection id. One plugin may serve several of them, each with its own secrets.
- Answer JSON within 10 s, at most 2 MiB. Any non-2xx answer counts as a failure.

| Route | Who calls it | Signed with |
|---|---|---|
| `GET /health`, `GET /capabilities` | channel health job, PBX (re)connect | channel: credential secret; PBX: events secret |
| `POST /channel/send` | each outbound message | credential secret |
| `GET /pbx/channels`, `GET /pbx/events?cursor=&wait=25` | after every (re)connect, then as a long poll | events secret |
| `GET /pbx/queues`, `GET /pbx/agents/{extension}` | queue and agent views | events secret |
| `POST /pbx/originate`, `/pbx/transfer`, `/pbx/hangup` | click-to-call and call control | control secret |

- **Sends:** dedupe them by `client_msg_id`. Lavin claims each message before it calls you, and retries a failed call later.
- **Breaker:** each plugin has its own circuit breaker. Failed sends count towards it, and so does a health pass in which you answered up for none of your accounts; a pass in which you answered up for any clears the count. When it opens, Lavin waits before it tries again.
- **Health:** each check calls `/health`, then `/capabilities`.
- **Long poll:** an empty `pbx/events` answer that comes back sooner than 1 s is held back that long.
- **PBX events:** hold an empty `pbx/events` poll for up to 25 s. Return events in PBX order with the next cursor. `pbx/channels` returns the live channels and the cursor that follows them.

## Inbound messages (channel)

Post them to `LAVIN_CHANNEL_WEBHOOK_URL/<account alias>`. The admin gives you the alias and the account's webhook secret. The body is `{"messages":[{"chat_id","message_id","sender_id","text","date"}]}`, at most 100 messages per call.

Lavin checks these in order:

1. The alias (404).
2. Your signature (401), before it reads the body.
3. The `webhook` capability (403).
4. The body (400).

A message whose `chat_id` + `message_id` was already stored is counted under `duplicates`, not stored again.

## Signatures

Every request, in both directions, carries two headers: `X-Lavin-Timestamp` (unix seconds) and `X-Lavin-Signature: v1=<hex>`. The signature is the HMAC-SHA256, under the shared secret, of this text:

```
v1:<timestamp>:<METHOD> <path with query>:<raw body>
```

The body is empty for a GET.

- Check the signature on the raw body, before parsing it, and compare in constant time.
- Refuse a timestamp more than 300 s away from now.
- Sign your webhook over the canonical path `/api/v1/channels/plugin/webhook/<alias>`, without any prefix that `LAVIN_CHANNEL_WEBHOOK_URL` may have.

## Network

Lavin's gateways and API (for connection tests) reach your proxy on the internal Docker network `lavin-plugin-adapters`. Your container is never on that network. Your proxy lets you reach only these:

- Lavin's API,
- the token endpoints,
- the channel webhook path (channel adapters only). If `LAVIN_CHANNEL_WEBHOOK_URL` is https, your proxy can check only the host and port, so the whole channel ingress is open to you,
- your manifest's `egress` hosts.
