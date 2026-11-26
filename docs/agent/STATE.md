# STATE — read me first (keep ≤ 60 lines; rewrite at the end of every session)

**Updated:** 2026-11-27 after T-010
**Phase:** Sprint 0
**Active task:** none — next is `T-011` (authz engine, M) or `T-009` (BFF, M); start in a fresh session

## Done so far
- Planning docs: PRD analysis, ADR-000..005, OpenAPI draft, permission matrix, migration `0001_platform_core.sql`.
- T-001 repo https://github.com/kayvanazarbarzin/lovin (public, proprietary LICENSE); `main` protected: PR + 1 review, required check `ci-ok`, admins bypass (agent commits directly to main).
- T-002 monorepo: pnpm workspaces (`apps/*`, `services/*`, `packages/*`, `tools/*`), Turborepo, TS 6 strict, ESLint flat (AGENTS size limits enforced), Prettier, Vitest 5, dependency-cruiser boundaries (`pnpm lint:deps`).
- T-003 Ruflo: fork tag `lavin-pin-2026-11-26`; 8 project skills in `.agents/skills`. Ruflo is NOT a dependency — run `npx -y ruflo@3.80.8` (AGENTS.md §9).
- T-004 CI (`.github/workflows/ci.yml`): lint/typecheck/test/test:integration, license gate, CycloneDX SBOM, pnpm audit, gitleaks, semgrep; AT-20 evidence.
- T-005 compose core (`pnpm stack:up`, `env.example` → `.env`): postgres16+pgvector, valkey, nats JetStream, keycloak 26 — digest-pinned, 127.0.0.1 ports.
- T-006 `tools/db-migrate` (`pnpm db:migrate`, `pnpm db:test-migrations`): roles lavin_migrator (DDL) / lavin_app (DML, audit INSERT-only).
- T-007 `packages/events`: envelope, transactional outbox, JetStream relay, inbox-dedupe consumer, DLQ, `pnpm events:replay`; AT-13 core evidence.
- T-008 realm `lavin` as code: `infra/keycloak/realm/lavin.yaml` applied by one-shot compose service `keycloak-config` (keycloak-config-cli) on every `pnpm stack:up` (script waits for it). Login theme `infra/keycloak/themes/lavin` (fa, RTL). Test AD: `pnpm stack:up:ad` (profile `test-ad`, own Samba image `infra/compose/samba-ad`). Tests: `tools/keycloak-realm` (Testcontainers, real browser flow + TOTP). AT-02 identity evidence. OTP voluntary + admin switch (owner).
- T-010 `apps/api` (Fastify 5 + Zod provider): `buildApp({verifyToken, readiness, issuer})`, jose JWKS verifier, correlation id, problem+json, `/health/live|ready` (DB+NATS), `GET /api/v1/me`, `/api/v1/openapi.json`; `pnpm api:dev`, `pnpm openapi:diff` (CI). Every route must set `config.permission`; permission keys → 403 until T-011 plugs in `requirePermission`.

## Identity facts for T-009/T-011
- Issuer `<keycloak>/realms/lavin`. Tokens: `tenant_id` claim (users: user-profile attribute, admin-only; AD: hardcoded LDAP mapper; service accounts: hardcoded claim), `groups` (AD groups `lavin-*`, short names), `aud` ∋ `lavin-api`, realm roles in `realm_access`. Access token 5 min, refresh rotation on.
- `lavin-web`: confidential, PKCE S256, redirect `${LAVIN_WEB_URL}/auth/callback`, post-logout `${LAVIN_WEB_URL}/`; back-channel logout URL not set yet (T-009 adds it to the realm YAML). No password grant anywhere.
- Service clients: `lavin-worker`, `lavin-channel-gateway`, `lavin-cti-gateway`, `lavin-eval-service` (client credentials, scope `lavin-service`).
- OTP voluntary (owner): asked only if the user enrolled it. `KEYCLOAK_ADMIN_OTP_REQUIREMENT=CONDITIONAL` (default `DISABLED`) makes it mandatory for realm roles `super_admin|security_admin|system_admin` (composite `mfa_required`). Granting these in the app must also grant the Keycloak role (sync not built yet).
- Project name stays `lavin` (owner cancelled the lovin rename).
- Issuer host follows the request host (dev mode, no `KC_HOSTNAME`); the API pins it via `OIDC_ISSUER` (default `http://localhost:${KEYCLOAK_PORT}/realms/lavin`): `localhost` vs `127.0.0.1` mismatch → 401.

## Toolchain facts (owner decisions)
- Node 22 (`.nvmrc`; local Node 24 is fine), pnpm 10.34.9 via `packageManager`.
- `pnpm-workspace.yaml` guards: `minimumReleaseAge` 7 days, `trustPolicy: no-downgrade`, `blockExoticSubdeps`. Images too: pick digests ≥7 days old.
- If a required peer is missing, declare it explicitly (auto-install-peers bypasses the age guard).
- New deps: install without asking only if named in the task's `Do:`; otherwise ask the owner. @types/node@22 pre-approved.
- Testcontainers: `@lavin/test-kit` has `freePort()` + `disableRyukOnWindows()` (Docker Desktop 29 ignores HostPort 0).
- Integration bootstrap (roles + migrate) still duplicated in db-migrate and events tests: extract to `@lavin/test-kit` at the third use.
- Local installs need `CI=true` (non-TTY) when pnpm wants to purge node_modules.
- keycloak-config-cli substitutes `$(env:X)` even inside YAML comments — never write one in a comment.

## Next 3 tasks
1. T-011 authz engine (M) — unblocked by T-010; plugs into the auth hook in apps/api/src/app.ts.
2. T-009 BFF session in web app (M); T-012 audit writer (S); T-016 Persian design system (M).
3. PoCs T-020 (Corteza), T-021 (BPMN, swarm), T-024 (LLM); T-022/T-023 by T-007.

## Open questions for the owner
- Local `.env` needs the new T-008/T-010 variables (see `env.example`, section "Realm `lavin`") before the next `pnpm stack:up`; the agent does not edit `.env`.

## Known risks / follow-ups
- Repo is public: gitleaks runs in CI on every push/PR.
- `/health/*` is public and not rate-limited: keep it off the public ingress (probes only).
- pnpm audit: 2 moderate (glob, minimatch) via testcontainers → archiver, dev-only.
- Break-glass login alerting (ADR-003 §Identity 3) not built: Keycloak stores LOGIN events (90 days); a forwarder to audit/alerts is still needed.
- Switching a running core stack to `test-ad`: `pnpm stack:down` first (Keycloak loads its truststore only at start).
- Corteza has no Persian locale (PoC T-020); no watermark-free BPMN designer (PoC T-021); Rubika has no webhook signature.
