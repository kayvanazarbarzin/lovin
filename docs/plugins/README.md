# Writing a Lavin plugin

T-549, [ADR-012](../architecture/ADR-012-plugin-extensions.md). For plugin authors. Start from the sample, [`examples/plugin-sample`](../../examples/plugin-sample): a small Go server that uses all four extension points and passes the sandbox tests.

A plugin is a container image that runs next to Lavin, never inside it. Lavin does not load your code. Your container gets its own network, its own proxy and its own login to Lavin.

## The four extension points

| Point | What you get | Guide |
|---|---|---|
| Events | Lavin posts signed events (`case.created.v1`, `deal.won.v1`, …) to `POST /events/v1` | [events.md](events.md) |
| API | Your own client token, with the permissions the tenant approved | below |
| UI slots | Your pages framed on Lavin's pages (`case.panel`, `settings.section`, …) | [ui-slots.md](ui-slots.md) |
| Adapters | Lavin's channel or PBX gateway calls your driver over HTTP | [adapters.md](adapters.md) |

## The bundle

You hand the operator a folder:

| File | What it is |
|---|---|
| `lavin-plugin.json` | The manifest (below) |
| `lavin-plugin.sig` | Your cosign signature over the manifest bytes |
| `sbom.cdx.json` | A CycloneDX SBOM of the image |
| `image/` | The image as an OCI layout (`docker save`, extracted) |

The manifest:

| Field | Meaning |
|---|---|
| `schema` | `1` |
| `id` | `<publisher>.<name>`, for example `lavin.sample` |
| `version`, `name`, `publisher` | Semver; display name; your publisher name |
| `license` | The SPDX licence of your plugin |
| `image.digest` | `sha256:` digest of the linux/amd64 image manifest in `image/` |
| `sbom.sha256` | SHA-256 of `sbom.cdx.json` |
| `permissions` | What your client may do, for example `support.case.view`. Never `iam.*` or `admin.*` |
| `events` | Events you subscribe to; each needs its view permission |
| `slots` | UI slots you serve |
| `egress` | Internet hosts you call, by exact name (ports 80 and 443 only) |
| `adapters` | `channel` and/or `pbx` drivers, with their capabilities |
| `resources` | `cpus` (at most 2) and `memory_mb` (32 to 2048) |

The installer refuses the bundle when the signature, the image digest, the SBOM hash or a licence does not check out. Every licence (yours and each SBOM component) must be on Lavin's allow list ([`license-policy.json`](../compliance/license-policy.json)): MIT, Apache-2.0, BSD, MPL-2.0 and similar; no GPL, LGPL or AGPL. Keep the image small and the SBOM honest: a base image with Debian or Alpine system packages usually brings GPL or LGPL components and is refused. The sample is a static Go binary on `scratch`.

## What your container gets

Environment, set by the installer:

| Variable | Value |
|---|---|
| `LAVIN_PLUGIN_ID` | Your plugin id |
| `LAVIN_API_URL` | Lavin's API base (add `/api/v1/...`) |
| `LAVIN_OIDC_ISSUER` | The issuer of your client tokens |
| `LAVIN_CLIENT_ID` | `plugin.<id>.<tenant>` |
| `LAVIN_CLIENT_KEY_FILE` | `/run/secrets/client_key`: your client's private key (EC P-256, PKCS#8 PEM) |
| `HTTP_PROXY`, `HTTPS_PROXY` (and lower case) | Your own proxy; every outbound call must use it |
| `LAVIN_UI_PORT`, `LAVIN_UI_ORIGIN`, `LAVIN_WEB_ORIGIN` | With slots: port `8080`, your pages' origin, Lavin's web origin |
| `LAVIN_ADAPTER_PORT` | With adapters or events: port `8081` |
| `LAVIN_CHANNEL_WEBHOOK_URL` | With a channel adapter: where to post inbound messages |

Nothing else. No database address, no password and no other plugin's key reach your container.

## The sandbox

- Your container runs as user `65532`, with a read-only root file system, no Linux capabilities, `no-new-privileges`, a 16 MB `/tmp`, at most 128 processes and the CPU and memory from your manifest. Keep state in memory or in Lavin.
- Its only network is internal. It has no route to Lavin's database, cache, message bus, file store, Keycloak, Jitsi or PBX, nor to the Docker host or the internet. It reaches only its proxy.
- The proxy lets through Lavin's API, the issuer's token, certificate and discovery endpoints, Lavin's channel webhook path (channel adapters), and your `egress` hosts on ports 80 and 443. Anything else gets `403`, and names that resolve to private addresses are refused.
- Lavin reaches you only through the same proxy: your pages on its UI port, `/adapter/v1/...` and `POST /events/v1` on its adapter port.

## Calling Lavin's API

1. Make a client assertion: a JWT signed ES256 with your client key, `kid` = the RFC 7638 thumbprint of its public key, `iss` and `sub` = `LAVIN_CLIENT_ID`, `aud` = `LAVIN_OIDC_ISSUER`, a fresh `jti`, `exp` within a minute.
2. Post it to `<LAVIN_OIDC_ISSUER>/protocol/openid-connect/token` with `grant_type=client_credentials`, `client_id`, `client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer` and `client_assertion`.
3. Call `<LAVIN_API_URL>/api/v1/...` with `Authorization: Bearer <access_token>`. Cache the token until shortly before it expires. Lavin answers only within the permissions and scope the tenant approved; anything else is `403` or `404`.

The API is described in [`openapi.yaml`](../api/openapi.yaml). The sample does this in `lavin.go`.

## Build, sign, hand over

```bash
docker build -t my-plugin:1.0.0 .
cosign generate-key-pair      # once; give cosign.pub to the operator by a trusted channel
cosign sign-blob --key cosign.key --use-signing-config=false --tlog-upload=false \
  --bundle lavin-plugin.sig lavin-plugin.json
```

Fill `image.digest` and `sbom.sha256` in the manifest before you sign it. The sample's [README](../../examples/plugin-sample/README.md) has every step. The operator installs the bundle with `pnpm plugin:install` ([runbook](../ops/runbooks/install-upgrade.md)); two security admins of each tenant then approve its permissions in `/admin/plugins`.

## Checklist

- Check every event signature, context token and adapter signature before you use the request.
- Treat a repeated event id or `client_msg_id` as done; Lavin may deliver twice.
- Never log tokens, keys or secrets; never put a token in a URL.
- Use Persian text and `rtl` by default; follow `locale` and `dir` from the context.
- Run the sample's tests against your plugin's container as a starting point: `pnpm --filter @lavin/plugin-sample test:integration`.
