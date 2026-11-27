# STATE — read me first (keep ≤ 60 lines; rewrite at the end of every session)

**Updated:** 2026-11-27 after T-012
**Phase:** Sprint 0
**Active task:** none — next is T-013 (org & user sync).

## Done so far
- Planning docs: PRD analysis, ADR-000..005, OpenAPI draft, permission matrix, migration `0001_platform_core.sql`.
- T-001 repo https://github.com/kayvanazarbarzin/lovin (public, proprietary LICENSE); `main` protected: PR + 1 review, required check `ci-ok`, admins bypass (agent commits directly to main).
- T-002 monorepo: pnpm workspaces, Turborepo, TS 6 strict (+ `erasableSyntaxOnly`), ESLint flat (AGENTS size limits), Prettier, Vitest 5, dependency-cruiser (`pnpm lint:deps`).
- T-003 Ruflo: fork tag `lavin-pin-2026-11-26`; 8 project skills in `.agents/skills`. Not a dependency — `npx -y ruflo@3.80.8`.
- T-004 CI (`.github/workflows/ci.yml`): lint/typecheck/test/test:integration, license gate, SBOM, pnpm audit, gitleaks, semgrep.
- T-005 compose core (`pnpm stack:up`, `env.example` → `.env`): postgres16+pgvector, valkey, nats JetStream, keycloak 26.
- T-006 `tools/db-migrate` (`pnpm db:migrate`): roles lavin_migrator (DDL) / lavin_app (DML, audit INSERT-only).
- T-007 `packages/events`: envelope, outbox, JetStream relay, inbox-dedupe consumer, DLQ, `pnpm events:replay`.
- T-008 realm `lavin` as code (`infra/keycloak/realm/lavin.yaml`, keycloak-config-cli on every `stack:up`), fa/RTL login theme, test AD (`pnpm stack:up:ad`), AT-02 evidence, OTP voluntary + admin switch.
- T-010 `apps/api`: Fastify 5 + Zod, JWKS verifier, correlation id, problem+json, `/health/*`, `/api/v1/me`, `/api/v1/openapi.json`, `pnpm openapi:diff` (CI).
- T-011 `packages/authz`: `loadAccess` (user/group/service bindings + org context) → `Access`; `hasPermission`/`requirePermission`, `scopeFilter` (parameterized WHERE), `applyFieldPolicy`; `createAuthorizer` (Valkey 30 s, per-tenant generation) + `onAuthzChanged` for `authz.changed.v1`; seed `pnpm authz:seed`. API guard: permission routes → `request.access` or 403 AUTHZ_DENIED; server wires Valkey + consumer `api-authz-cache`.

## How to use authz (T-013 and every module)
- T-012: `apps/api/src/modules/audit` exposes `writeAudit(tx, entry)`; migration 0003 links SHA-256 rows under a tenant lock. API records authorization denials, serves scoped `/audit/events`, and verifies the chain on startup and daily. Local chain verified.
- Route: `config: { permission: '<key>' }` → guard runs; handler uses `request.access`.
- Repo: `scopeFilter(access, key, { columns: { tenant, businessUnit?, team?, assignee?, owner? }, firstParameter? })` → `{ text, values }`; out-of-scope → 404.
- Response: `applyFieldPolicy(access, 'crm.contact', record)`; redactable fields optional in Zod.
- Any change to roles, bindings, field policies → `writeOutbox(tx, createEvent({ event_type: AUTHZ_CHANGED_EVENT, … }))` in the same transaction.
- Seed after migrate: `pnpm db:migrate && pnpm authz:seed` (additive; never overwrites template grants).

## Identity facts
- Issuer `<keycloak>/realms/lavin`. Tokens: `tenant_id`, `groups` (short names `lavin-*`), `aud` ∋ `lavin-api`, `azp`; service tokens also `principal_type: service` (scope `lavin-service`). Access token 5 min, refresh rotation.
- `lavin-web`: confidential, PKCE S256; back-channel logout URL not set yet (T-009). No password grant anywhere.
- Service clients: `lavin-worker`, `lavin-channel-gateway`, `lavin-cti-gateway`, `lavin-eval-service` (client credentials).
- Role bindings: user → `orgs.user_profile.id` (T-013 must create profiles), group → token group name, service → client id. Realm roles in tokens grant nothing in the app.
- Admin OTP switch `KEYCLOAK_ADMIN_OTP_REQUIREMENT=CONDITIONAL` for `super_admin|security_admin|system_admin`; granting these in the app must also grant the Keycloak role (not built).
- API pins issuer via `OIDC_ISSUER`; `localhost` vs `127.0.0.1` mismatch → 401.

## Toolchain facts (owner decisions)
- Node 22 (`.nvmrc`), pnpm 10.34.9; `minimumReleaseAge` 7 days, `trustPolicy: no-downgrade`, `blockExoticSubdeps`; images ≥7 days old.
- New deps: only if named in the task's `Do:`; otherwise ask. @types/node@22 pre-approved. Missing peers → declare explicitly.
- `@lavin/test-kit`: `freePort`, `disableRyukOnWindows`, `startLavinDatabase` + `withClient` + `MIGRATIONS_DIR` (Testcontainers pg16, roles as compose).
- Local installs need `CI=true`. keycloak-config-cli substitutes `$(env:X)` even in YAML comments.
- No TS parameter properties/enums (Node type stripping; `erasableSyntaxOnly` enforces it).

## Next 3 tasks
1. T-013 org & user sync (S): profiles on login, group_role_mapping → bindings, `/me` with effective permissions, AT-17 test, install step tenant row + break-glass → super_admin (owner approved).
2. T-009 BFF session (M); T-014 RBAC acceptance tests (S); T-016 design system (M).
3. PoCs T-020 (Corteza), T-021 (BPMN, swarm), T-024 (LLM); T-022/T-023 by T-007.

## Local environment (owner authorized the agent to manage `.env` and run DB commands, 2026-11-27)
- `.env` exists (gitignored): 11 stack passwords carried over from the old session file the stack was started with, plus realm/API variables (new secrets, new `LAVIN_TENANT_ID`). Values never go into chat/logs; `Read(./.env)` deny stays.
- Scripts reading `.env` (`pnpm stack:up|db:migrate|authz:seed|api:dev`) need the sandbox disabled. Local DB migrated + seeded; realm applied; API smoke green.
- No `orgs.tenant` row for `LAVIN_TENANT_ID` yet (T-013 install step). Old session file `stack.env` deleted.

## Open questions for the owner
- none

## Known risks / follow-ups
- Repo is public: gitleaks in CI. `/health/*` public, not rate-limited: probes only. pnpm audit: 2 moderate, dev-only.
- Break-glass login alerting not built (Keycloak keeps LOGIN events 90 days).
- Postgres RLS (ADR-003 second layer) not enabled yet; scopeFilter is the only row filter today.
- Switching a running stack to `test-ad`: `pnpm stack:down` first. Samba test container was once unhealthy at start (passed on retry).
- Corteza has no Persian locale (T-020); no watermark-free BPMN designer (T-021); Rubika has no webhook signature.
