# Plugin pages in Lavin (UI slots)

T-547, [ADR-012](../architecture/ADR-012-plugin-extensions.md) §2. For plugin authors.

## Slots

Declare the slots in `lavin-plugin.json` as `"slots": [...]`. There are five fixed slots:

| Slot | Where it shows | Who sees it |
|---|---|---|
| `lead.panel` | On a lead page | Anyone who may see that lead |
| `deal.panel` | On a deal page | Anyone who may see that deal |
| `case.panel` | On a support case page | Anyone who may see that case |
| `settings.section` | On `/admin/plugins` | Holders of `iam.role.manage` for the whole tenant |
| `nav.entry` | A side-menu link to `/plugins/<id>` | Holders of at least one permission approved for the plugin |

Lavin decides who sees a slot, on the server. Your page still has to check the context token.

## Serving the pages

- Serve each declared slot at `GET /slots/<slot>` on port `8080` of your container. `LAVIN_UI_PORT` is set when the plugin has slots.
- `LAVIN_UI_ORIGIN` is that origin and `LAVIN_WEB_ORIGIN` is Lavin's web origin (from `LAVIN_WEB_URL` in Lavin's `.env`; T-549). Put them in your page's CSP (`script-src`, `form-action`, `frame-ancestors`), and post the ready message to `LAVIN_WEB_ORIGIN`. A sandboxed frame has an opaque origin, so `'self'` in a CSP may not match your own files there.
- The operator runs the install with `--ui-origin https://<host>`. That host is yours alone, never Lavin's host. Lavin frames `<ui origin>/slots/<slot>`.

## The frame

The page runs in `<iframe sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer">`. It has no `allow-same-origin`, so the page has an opaque origin. It cannot read Lavin's DOM, cookies or storage, and it has no storage of its own (`localStorage` and `document.cookie` throw `SecurityError`). Popups and top-level navigation are blocked.

Lavin's page allows frames only from the origins of the tenant's enabled plugins (CSP `frame-src`).

The page is part of a Lavin page:
- no `<main>` element;
- headings start at `h2`;
- give the page a `<title>`, and keep it accessible (Lavin's pages pass axe with your frame in them).

## Getting the context

1. When your page loads, make a `MessageChannel`. Post `{ type: 'lavin.plugin.ready' }` to `window.parent` and pass `port2` in the transfer list. Use Lavin's web origin as the target (from your configuration); the message carries nothing secret, so `'*'` also works.
2. Repeat every few hundred milliseconds, with a new channel each time, until the answer comes. Lavin may still be loading when your first message arrives.
3. The answer arrives on `port1`:

```js
const channel = new MessageChannel();
channel.port1.onmessage = (event) => useContext(event.data);
window.parent.postMessage({ type: 'lavin.plugin.ready' }, lavinOrigin, [channel.port2]);
```

The answer looks like this:

```json
{
  "type": "lavin.plugin.context",
  "token": "<JWT>",
  "slot": "lead.panel",
  "record": { "type": "lead", "id": "<uuid>" },
  "locale": "fa",
  "dir": "rtl"
}
```

`record` is `null` outside the record panels. Lavin answers only a ready message that comes from your frame's own window and carries a port. It answers on that port only, so the token reaches the document that asked and never goes in a URL.

## The context token

The token is ES256 and lasts 5 minutes. Verify it on your server, never in the browser alone.

**Keys.** Get the keys from `GET /api/v1/plugins/context-keys` (a JWKS), calling it with your plugin's own client token. Each tenant has its own key.

**Header and claims.** Check all of these:

| Field | Value |
|---|---|
| `typ` (header) | `lavin-plugin-context+jwt` |
| `iss` | `urn:lavin:plugin-context` |
| `aud` | Your client id, `plugin.<id>.<tenant>` |
| `sub` | The person's Lavin user id |
| `tenant_id` | The tenant |
| `slot` | The slot that opened the page |
| `record` | `{ type, id }`, present only in record panels |
| `exp`, `iat`, `jti` | Standard expiry, issue time and token id |

Exchange the token once for your own short session. Do not reuse it.

The token says who opened the page. It grants nothing. Your plugin reads data with its own client token, within the permissions the tenant approved.

## Look and direction

- Bundle [`lavin-tokens.css`](lavin-tokens.css). It has Lavin's colors, font stack and radius, and a test keeps it equal to Lavin's own.
- Set `lang` and `dir` on `<html>` from the context message.
- Use logical CSS properties (`margin-inline-start`, `text-align: start`) so one stylesheet works for both `rtl` and `ltr`.
