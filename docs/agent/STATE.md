# STATE — read me first (keep ≤ 60 lines; rewrite at the end of every session)

**Updated:** 2026-11-27 after T-113 (BPM definition lifecycle)
**Phase:** F2 (CRM, BPM & Kanban, Support)
**Active task:** none — next is T-114 (DMN decision tables). Sprint 0 owner blocks: `docs/sprints/sprint-0.md` §2.

## Done so far
- Planning docs: PRD analysis, ADR-000..005, OpenAPI draft, permission matrix, migration `0001_platform_core.sql`. T-001 repo https://github.com/kayvanazarbarzin/lovin (public, proprietary LICENSE); `main` protected: PR + 1 review, required check `ci-ok`, admins bypass (agent commits directly to main).
- T-002 monorepo: pnpm workspaces, Turborepo, TS 6 strict (+ `erasableSyntaxOnly`), ESLint flat (AGENTS size limits), Prettier, Vitest 5, dependency-cruiser (`pnpm lint:deps`). T-003 Ruflo: fork tag `lavin-pin-2026-11-26`; 8 project skills in `.agents/skills`; session skills `start-task`, `finish-task`, `review-task`, `new-adr` there too (were `.github/prompts`). Not a dependency — `npx -y ruflo@3.80.8`.
- T-004 CI (`.github/workflows/ci.yml`): lint/typecheck/test/test:integration, license gate, SBOM, pnpm audit, gitleaks, semgrep.
- T-005 compose core (`pnpm stack:up`, `env.example` → `.env`): postgres16+pgvector, valkey, nats JetStream, keycloak 26. T-006 `pnpm db:migrate`: roles lavin_migrator (DDL) / lavin_app (DML, audit INSERT-only). T-007 `packages/events`: outbox, JetStream relay, inbox dedupe, DLQ, `pnpm events:replay`. T-008 realm `lavin` as code (`infra/keycloak/realm/lavin.yaml`, keycloak-config-cli on every `stack:up`), fa/RTL login theme, test AD (`pnpm stack:up:ad`), AT-02 evidence, OTP voluntary + admin switch.
- T-010 `apps/api`: Fastify 5 + Zod, JWKS verifier, correlation id, problem+json, `/health/*`, `/api/v1/me`, `/api/v1/openapi.json`, `pnpm openapi:diff` (CI).
- T-011 `packages/authz`: `loadAccess` (user/group/service bindings + org context) → `Access`; `hasPermission`/`requirePermission`, `scopeFilter` (parameterized WHERE), `applyFieldPolicy`; `createAuthorizer` (Valkey 30 s, per-tenant generation) + `onAuthzChanged` for `authz.changed.v1`; seed `pnpm authz:seed`. API guard: permission routes → `request.access` or 403 AUTHZ_DENIED; server wires Valkey + consumer `api-authz-cache`.
- T-012 audit chain: `apps/api/src/modules/audit` (`writeAudit(tx, entry)`), migration 0003, `/audit/events`, startup + daily verify. T-013 `apps/api/src/modules/orgs`: profile upsert on first request per token (`loginAuthorizer`), migration 0004 (`directory_groups`, `directory_active`, `identity_observed_at`, `version`, `tenant.break_glass_sub`), `auth.group_role_mapping` for AD profiles, `/me` with `id`, `teams`, `permissions`; operator CLIs `pnpm org:install` (tenant row + break-glass → super_admin) and `pnpm org:sync` (LDAP full sync → profiles) via `packages/http` Keycloak admin adapter. AT-17 green.
- T-015 `packages/settings` (CATALOG, `conf.value` versions, KEK envelope secrets, log redactor) + `modules/settings` (`/admin/settings*`, `/approve`, `/rollback`, `/admin/secrets/{name}`); migration 0005; `apps/api/src/db.ts` `transaction`, `deny.ts` `sendDenied` (audited 403/404). T-014 AT-01/AT-08 green (`rbac.integration.test.ts`); test-kit `createTestIssuer` + `createPerson(db, issuer, { tenantId, role, scope?, teams?, businessUnitId? })`.
- T-016 (blocked part: Playwright/axe) `packages/i18n` (Jalali⇄UTC, formatters, `normalizePersian`, `t()`, fa.json/en.json) and `packages/ui` (Tailwind 4 tokens `styles.css`, Vazirmatn vendored, Radix-based primitives, JalaliDatePicker, Calendar). T-009 (blocked part: Playwright) `apps/web` Next.js 15 BFF: `lib/auth/flow.ts` + `store.ts`, routes `/auth/*`, `lib/session.ts` (`requireSession`, `apiFetch`); `pnpm web:dev`. Realm back-channel URL `KEYCLOAK_WEB_BACKCHANNEL_URL`.
- T-023 `services/cti-gateway` (AMI client + resync, call store with guarded transitions, `call.*.v1` events); test PBX image `infra/compose/asterisk`, profile `cti`; report `docs/poc/asterisk.md`. T-022 (blocked part: real Bale check) `services/channel-gateway` webhook + inbound/outbound idempotency, AT-03 green; `docs/poc/bale.md`. T-020 Corteza GO (`docs/poc/corteza.md`, 5 conditions): `services/crm-adapter` (client, `CrmRepository` with pushed-down scope, cursor projector into `sale.crm_record` — tables only in the PoC test DB until the F2 migration), profile `crm`.
- T-021 option A: `packages/bpmn` (design model → BPMN XML), `apps/web` `/admin/bpm/designer` (React Flow), Flowable 7.2 + outbox listener (`infra/compose/flowable`, profile `bpm`), `services/workflow-facade` (REST client, relay); `docs/poc/bpmn-designer.md`. T-024: qwen2.5:7b CPU default, phi4-mini fast tier, bge-m3 (`docs/poc/llm.md`), profile `ai`. T-025 E2E-02 slice: `apps/api` modules `tasks` (board, transition via Flowable outcome, SSE, projector), `support` (POST /cases, process starter, SLA escalation), `cti` (screen pop); AT-06/AT-07 green; `docs/acceptance-evidence/E2E-02.md`, `docs/sprints/sprint-0.md`.
- T-101 `apps/worker` (`pnpm worker:dev`, `/health` on `WORKER_HEALTH_PORT`): engine relay, outbox→NATS relay, consumers from `backgroundConsumers` (`@lavin/api`; the API process no longer consumes slice events), Corteza projector + `crm-reconcile` only with `CORTEZA_API_URL` (token = secret `crm.corteza.token`). Crash/restart test exact-once per hop; KPI-03 p95 2.1 s. T-102: schema `sale` (ADR-006, migration 0006, local DB migrated), projector keyed by tenant, `reconcileEntity`. T-103: Corteza service account (`pnpm crm:setup`, secret `crm.corteza.client_secret`, env `CORTEZA_CLIENT_ID`), `update({ fields, revision })` → `CrmConflictError` (412), batched projector + `crm.<entity>.changed.v1`, Lavin id of a CRM record = `recordAggregateId` (reversible, `recordIdOf`). T-104: `modules/crm` `/leads` (ETag = revision, If-Match, `crm.contact` policy), API env `CORTEZA_*` + `LAVIN_TENANT_ID`; test-kit `startCorteza`. T-105: intake consent rule + `Idempotency-Key` (`modules/crm/idempotency.ts`), `modules/consent` `recordConsent`; API CRM test setup `src/test-support/crm.ts` (`startCrmApi`). T-106: phones in E.164 (`normalizeIranPhone`), duplicate candidates, merge/rollback (`sale.lead_merge`, migration 0007, local DB migrated), tasks `relinkTasks`. T-107: scoped Corteza `/accounts*` + `/contacts*`; Timeline 360 merges message/call/deal/task/case projections newest-first with per-source scope and cursor (integration 4/4).
- T-026: `docs/bpmn` contains the end-to-end customer journey, 20 subsystem designs, a source catalog, and the Persian presentation. All 21 BPMN files passed schema and import checks. The PNG and source bundle is in `output/bpmn/lavin-bpmn-assets.zip`.
- T-108: `crm.lead_scoring` is a critical tenant setting with source/status rules and test examples. Worker re-scores live Corteza leads on lead and setting events. Lead PATCH requires an audited `score_override_reason`. T-113: workflow definition drafts, validation, simulation, two-user deployment and rollback through API, with designer BFF submission. Migration 0008 and real HTTP/Flowable integration 4/4.

## How to use authz (every module)
- Every authenticated request gets `request.access` (also on `authenticated` routes); `/me` reads it. Audit: `writeAudit(tx, entry)` from `modules/audit/index.ts` inside the same transaction as the change. Out-of-scope/denied in a handler: `sendDenied(audit, request, reply, { status: 403|404, action })`.
- New setting: add a `SettingDefinition` to CATALOG; secrets: `storeSecret`/`readSecret` with the KEK (`LAVIN_KEK_FILE`).
- Route: `config: { permission: '<key>' }` → guard runs; handler uses `request.access`.
- Repo: `scopeFilter(access, key, { columns: { tenant, businessUnit?, team?, assignee?, owner? }, firstParameter? })` → `{ text, values }`; out-of-scope → 404.
- Response: `applyFieldPolicy(access, 'crm.contact', record)`; redactable fields optional in Zod.
- Any change to roles, bindings, field policies → `writeOutbox(tx, createEvent({ event_type: AUTHZ_CHANGED_EVENT, … }))` in the same transaction.

## Identity facts
- Issuer `<keycloak>/realms/lavin`. Tokens: `tenant_id`, `groups` (short names `lavin-*`), `aud` ∋ `lavin-api`, `azp`; service tokens also `principal_type: service` (scope `lavin-service`). Access token 5 min, refresh rotation.
- `lavin-web`: confidential, PKCE S256, back-channel logout via `KEYCLOAK_WEB_BACKCHANNEL_URL`. No password grant anywhere. Service clients: `lavin-worker`, `lavin-channel-gateway`, `lavin-cti-gateway`, `lavin-eval-service` (client credentials).
- Role bindings: user → `orgs.user_profile.id` (created on first request), group → token group name, AD profiles also via `auth.group_role_mapping` (DN / name / path), service → client id. Realm roles in tokens grant nothing in the app.
- Admin OTP switch `KEYCLOAK_ADMIN_OTP_REQUIREMENT=CONDITIONAL` for `super_admin|security_admin|system_admin`; granting these in the app must also grant the Keycloak role (not built).
- API pins issuer via `OIDC_ISSUER`; `localhost` vs `127.0.0.1` mismatch → 401.

## Toolchain facts (owner decisions)
- Node 22 (`.nvmrc`), pnpm 10.34.9; `minimumReleaseAge` 7 days, `trustPolicy: no-downgrade`, `blockExoticSubdeps`; images ≥7 days old.
- New deps: only if named in the task's `Do:`; otherwise ask. @types/node@22 pre-approved. Missing peers → declare explicitly.
- `@lavin/test-kit`: `freePort`, `disableRyukOnWindows`, `startLavinDatabase` + `withClient` + `MIGRATIONS_DIR` (Testcontainers pg16, roles as compose), `startFlowable(network)` (Flowable + listener; `rest`, `connection`, `data`).
- Local installs need `CI=true`. keycloak-config-cli substitutes `$(env:X)` even in YAML comments. No TS parameter properties/enums (`erasableSyntaxOnly`).

## Next tasks
1. T-114 DMN (dmn-moddle named in ADR-002) → T-118; T-120 case lifecycle → T-121.
2. T-017 once T-009/T-016 are done.

## Local environment (owner authorized the agent to manage `.env` and run DB commands, 2026-11-27)
- `.env` exists (gitignored): 11 stack passwords carried over from the old session file the stack was started with, plus realm/API variables (new secrets, new `LAVIN_TENANT_ID`). Values never go into chat/logs; `Read(./.env)` deny stays.
- Scripts reading `.env` (`pnpm stack:up|db:migrate|authz:seed|api:dev`) need the sandbox disabled. Order: `db:migrate && authz:seed && org:install`. Local DB through 0008, seeded, tenant installed; `.secrets/lavin.kek` + `LAVIN_KEK_FILE` in `.env`; realm applied; API smoke green.

## Open questions for the owner
- Approve `@playwright/test` + `@axe-core/playwright` (unblocks AT-11/axe in T-016, Playwright checks in T-009/T-017)?
- Approve OpenTelemetry SDK + obs profile (collector, Prometheus, Jaeger, VictoriaLogs — Tempo/Loki are AGPL)? Unblocks T-018.
- Bale bot token for T-022's real check: put `BALE_TEST_BOT_TOKEN` (+ `BALE_TEST_CHAT_ID`) in `.env`, never in chat.

## Known risks / follow-ups
- Repo is public: gitleaks in CI. `/health/*` public, not rate-limited (probes only). `pnpm audit:security` passes with 2 moderate after the Next.js PostCSS override. Commits not pushed since T-012: CI evidence pending. A broad API integration run hit the pre-existing E2E-02 SLA/Flowable timeout (3 `slice.integration.test.ts` failures); the isolated T-107 suite is 4/4.
- Break-glass login alerting not built (Keycloak keeps LOGIN events 90 days). AD scope changes reach the API only after `pnpm org:sync` (or the user's next token); no scheduled sync yet. Admin roles granted in the app still don't grant the Keycloak role (OTP switch).
- Postgres RLS (ADR-003 second layer) not enabled yet; scopeFilter is the only row filter. Switching a running stack to `test-ad`: `pnpm stack:down` first. Samba test container was once unhealthy at start (passed on retry). Corteza has no Persian locale (T-020); no watermark-free BPMN designer (T-021); Rubika has no webhook signature.
