# ADR-012 — Plugins run outside Lavin: events, API, adapters and UI slots (P2 marketplace)

- Status: **Accepted** (owner decision 2026-12-13, T-534) — follow-up tasks T-545…T-549, each starts
  when the owner asks
- Refs: PRD goal («توسعه‌پذیر… فاقد وابستگی به افزونه تجاری اجباری»), PRD §2.2 LIC-GATE-001, PRD §4 P2,
  ADR-000 §3, ADR-003 §8 (dual approval), ADR-011 (rejected: the panel never changes the host), AGENTS §4

## Context
Lavin is extended only inside the repo: adapters behind ports (`ChannelConnector`, `PbxDriver`, engine
clients), consumers of `evnt.outbox` events, feature flags; no third-party code runs. API and worker
hold every tenant's data and the KEK, so a plugin inside them would see all of it. Core must work
offline and every licence must pass the allowlist.

## Decision
1. **No code in Lavin's processes.** A plugin is its own container. API, worker and web never load
   plugin code (no runtime `npm install`, no dynamic import, no plugin JS on Lavin's origin).
2. **Four extension points, all through existing guards:**
   - *Events out:* a curated public catalogue of `*.v1` events (versioned JSON Schemas in
     `packages/contracts`) delivered as signed webhooks by a worker consumer: retry with backoff, dead
     letters, dedupe by `event_id`. No direct NATS access. (T-546, owner 2026-12-14: signed with the
     tenant's own ES256 key from the JWKS, no shared secret; sent only to the plugin's own proxy, an
     address derived from its id, so there is no entered URL to guard against SSRF.)
   - *API in:* the public REST API (`docs/api/openapi.yaml`) with one Keycloak service client per
     installed plugin (`principal_type: plugin`, which the API takes as a service principal and every
     other service refuses; T-545). Its role binding holds only the permissions the
     manifest declares and an admin approved, scoped by `scopeFilter`; field policies, audit and rate
     limits apply as for any caller. No database access.
   - *Adapters:* a plugin may implement an existing port (channel, PBX, ads connector) over a small
     HTTP contract; the gateway treats it as a driver with declared capabilities, off by default.
   - *UI slots:* a fixed list (record side panel for lead / deal / case, a settings section, a nav
     entry) rendering the plugin's page in a sandboxed iframe on its own origin. Context (record id,
     locale, direction) goes by `postMessage`; the plugin gets a short-lived token for its own client.
3. **Packaging and signing:** OCI image pinned by digest + `lavin-plugin.json` (id, version,
   publisher, permissions, events, slots, egress hosts, SPDX licence, SBOM). Signed with cosign
   (Apache-2.0) and verified offline against publisher keys the security admin installed. The
   "marketplace" is a signed catalogue file an admin imports; no online store by default.
4. **Install = operator, enable = panel** (consistent with ADR-011). `pnpm plugin:install <bundle>`
   checks signature, digest and licence, then writes a compose override. The panel enables a plugin
   per tenant only after a second admin approves its permissions (ADR-003 §8 `auth.change_request`),
   shows health, and disables it (client binding removed at once). Registry rows live in `conf`.
5. **Sandbox:** plugin network has no route to postgres, valkey, nats, seaweedfs or Jitsi; egress
   only to manifest hosts through a proxy; non-root, read-only root fs, `cap_drop: ALL`, CPU/memory
   limits; secrets only via `conf.secret_ref`, written by admins, never readable back.
6. **Licence check:** the install CLI runs the manifest SPDX and the image SBOM through
   `tools/license-gate`; off the allowlist → refused unless LICENSE-DECISION records an exception.

## Alternatives considered
- In-process JS plugins (npm, `vm`/isolated-vm): richest integration; one flaw exposes all tenants.
- In-process WebAssembly (wasmtime/Extism): good isolation, but each host function is new API surface.
- No marketplace: extensions only by pull request to this repo; no new risk, no third parties.

## Consequences
- (+) Third-party code never shares a process or network with Lavin's data; authz, audit, outbox,
  SSRF guard and licence gate are reused, not duplicated. Works offline; removal is one switch.
- (−) Event catalogue and adapter contract become versioned public APIs (breaking = new version).
- (−) iframe UI feels less native; plugins must ship RTL/Persian themselves (we publish CSS tokens).
- (−) New pieces: webhook delivery, registry, install CLI, slot host, egress proxy; cosign is a new
  tool dependency. Rough size: 5 tasks of M — (1) event catalogue + signed webhooks; (2) registry,
  install CLI, per-tenant enable; (3) UI slot host; (4) HTTP adapter contract; (5) sample plugin +
  sandbox security tests.

## Owner approval needed
Yes — new public API/event contracts, service principals in RBAC, new containers and a dependency.
