# Plugin events

T-546, [ADR-012](../architecture/ADR-012-plugin-extensions.md) §2. For plugin authors. The full contract is [`events.schema.json`](events.schema.json) (JSON Schema 2020-12, one `$defs` entry per event).

## Declare

```json
"permissions": ["support.case.view", "crm.deal.view"],
"events": ["case.created.v1", "case.closed.v1", "deal.won.v1"]
```

Only events from the catalogue below are allowed. Each one needs its view permission in `permissions`. The installer refuses anything else.

| Event | Needs | About |
|---|---|---|
| `lead.created.v1` | `crm.lead.view` | a new lead (form, API, person) |
| `crm.lead.changed.v1` | `crm.lead.view` | a lead created, updated or deleted in the CRM |
| `contact.created.v1` | `crm.contact.view` | a new contact |
| `deal.stage_changed.v1` | `crm.deal.view` | a deal moved to another stage |
| `deal.won.v1` | `crm.deal.view` | a deal reached a won stage |
| `case.created.v1` | `support.case.view` | a new support case |
| `case.assigned.v1` | `support.case.view` | a case assigned to a person |
| `case.closed.v1` | `support.case.view` | a case closed |

You receive an event only when all of these hold:

- the plugin is enabled for the tenant,
- it subscribes to the event,
- with the scope the admin approved, it could read the record through the API.

For example, a plugin approved for one team gets no events about another team's cases.

## Receive

- Lavin sends `POST /events/v1` to port `8081` of your container. `LAVIN_ADAPTER_PORT` is set when the manifest declares events or adapters.
- Lavin reaches you only through your own proxy. No address is configured anywhere.
- The body is JSON: `event_id`, `event_type`, `tenant_id`, `occurred_at` (UTC, ISO 8601), `aggregate_type`, `aggregate_id`, `aggregate_version` and `payload`.
- Payloads hold ids only, no personal data. CRM events carry the record's `team_id` and owner as they were when it happened. Read the record through the API with your own token when you need more.
- Objects may gain fields within `v1`: ignore the ones you do not know. A breaking change is a new `v2` event.
- Answer any `2xx` once you have stored the event. Do the work later.

## Check the signature

Each request carries these headers:

| Header | Value |
|---|---|
| `X-Lavin-Timestamp` | Unix seconds |
| `X-Lavin-Event-Id` | the event id |
| `X-Lavin-Key-Id` | the `kid` of the key that signed it |
| `X-Lavin-Signature` | `es256=<base64url of the 64-byte r‖s signature>` |

The signature is ECDSA P-256 with SHA-256 over this UTF-8 text:

```
v1:<X-Lavin-Timestamp>:<audience>:POST /events/v1:<raw body>
```

`<audience>` is your own client id, `plugin.<your plugin id>.<tenant id>`. One tenant key signs the events of every plugin, so a request copied from another plugin does not verify at yours. The key is in the tenant's JWKS at `GET /api/v1/plugins/context-keys`, which you call with your own token. Pick the key whose `kid` equals `X-Lavin-Key-Id`. The other key in that set signs UI context tokens.

Before you parse the body:

1. Refuse the request when the timestamp is more than 300 s away from your clock.
2. Refuse it when the signature does not verify on the raw bytes.

`verifyEventSignature` in `packages/http/src/plugin-events.ts` is a reference for this check. In WebCrypto: `crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, text)`.

## Delivery

- Lavin's worker sends each event to each plugin once. Redeliveries of the same event inside Lavin are deduplicated.
- Lavin retries when there is no `2xx`, including network errors, timeouts after 10 s, and redirects (Lavin does not follow redirects). Retries back off from about 10 s up to an hour between tries. After 12 attempts the delivery is kept as a dead letter.
- A retry can still reach you after you stored the event, for example when your answer was lost. Keep the `event_id`s you have seen (from the signed body, not the unsigned header) and drop repeats.
- While one of your deliveries waits for a retry, your other pending deliveries wait too, so a plugin that is down is not called once per event.
- Events can arrive out of order. Use `aggregate_version` (it grows for each record) and `occurred_at` to order them.
- Events are not sent while the plugin is disabled. If you are disabled, or the record leaves your scope, before a pending delivery is sent, it is dropped and never sent.
