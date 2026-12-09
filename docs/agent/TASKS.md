# TASKS — ordered queue for the coding agent

How to use: search for the task ID; read only that block. Take the first `todo` task whose `Depends` are all `done`.
Each task fits one session. `Size`: S ≤ ½ day, M ≤ 2 days (split if bigger). `Mode`: `single` (default) or `swarm` (Ruflo multi-agent).
Fields: `Read` = the only files to open · `Do` = scope · `Done when` = checks you must run · `Evidence` = one-line result summary.
Phases F2–F6 are listed as epics; expanding an epic into tasks is itself a task (`T-1xx EXPAND`), done when its predecessor phase is done.

---
## Phase F0/F1 — Sprint 0 and Foundation

### T-001 · Repository bootstrap
Status: done · Size: S · Mode: single · Depends: —
Read: `AGENTS.md`, `docs/agent/SETUP.md` §1
Do: Create GitHub repo `lavin` (private), push this scaffold as the first commit on `main`, protect `main` (PR + 1 review + CI green), add `.gitignore` (node, next, env, coverage), `.editorconfig`, `LICENSE` (owner to choose; default proprietary notice).
Done when: `git log --oneline` shows the scaffold commit on the remote; branch protection visible in repo settings.
Evidence: repo `kayvanazarbarzin/lovin` (public, owner choice); `git log --oneline origin/main` shows scaffold + T-001 commits; `gh api .../branches/main/protection` → reviews=1, force_push=false, deletions=false, admins bypass. Required CI check deferred to T-004.

### T-002 · Monorepo skeleton
Status: done · Size: M · Mode: single · Depends: T-001
Read: ADR-000 §1, §4 · PRD §20.5 (search "Monorepo")
Do: pnpm workspaces + Turborepo; folders `apps/{web,api,worker}`, `services/{crm-adapter,workflow-facade,channel-gateway,cti-gateway,ai-gateway,eval-service}`, `packages/{authz,contracts,events,i18n,ui,settings,http,observability,test-kit}`; shared `tsconfig.base.json` (strict, noUncheckedIndexedAccess), ESLint flat config + Prettier, Vitest workspace; each package has `index.ts` + one passing smoke test; `dependency-cruiser` rule: no imports of another module's non-index files.
Done when: `pnpm install && pnpm lint && pnpm typecheck && pnpm test` green; a deliberate cross-module internal import fails `pnpm lint:deps`.
Evidence: 2026-11-26 — install OK (pnpm 9.15.9); `pnpm lint` ✔ (eslint + depcruise: 0 violations, 36 modules); `pnpm typecheck` 18/18; `pnpm test` 18/18. Deliberate `modules/beta → modules/alpha/internal.ts` and `packages/http → packages/authz/src/deep.ts` → `lint:deps` exit 2 with `no-api-module-internals` + `no-workspace-package-internals`; import via `alpha/index` allowed.

### T-003 · Ruflo pin and skills
Status: done · Size: S · Mode: single · Depends: T-002
Read: `docs/agent/SETUP.md` §2–4, PRD §20.1–20.2
Do: verify global `ruflo` skill; add `ruflo@3.80.8` as exact dev dependency; run `ruflo init`, review and commit only needed files; run `doctor`, `discover-plugins`, `mcp list` and save output summary to `docs/dev/ruflo-setup.md`; install the recommended project skills; commit `skills-lock.json`; record fork tag/SHA in DECISIONS.md.
Done when: `npx skills list` shows exactly the recommended set; `pnpm exec ruflo --version` = 3.80.8; `pnpm audit --prod` unaffected (Ruflo is dev-only).
Evidence: 2026-11-26 — `npx skills list` = exactly the 9 recommended skills (source kayvanazarbarzin/ruflo@lavin-pin-2026-11-26); `pnpm exec ruflo --version` → v3.80.8; `pnpm audit --prod` → no known vulnerabilities; doctor 24 pass / 12 optional warnings. Details: `docs/dev/ruflo-setup.md`.
Amended 2026-11-27 (owner, during T-004): Ruflo removed from devDependencies (its tree fails pnpm trust/age guards); run as `npx -y ruflo@3.80.8` → `ruflo v3.80.8`; `cost-compact-context` removed (works only inside the Ruflo repo) → 8 skills in `skills-lock.json`.

### T-004 · CI pipeline
Status: done · Size: M · Mode: single · Depends: T-002
Read: AGENTS.md §7–8, LICENSE-DECISION §4
Do: GitHub Actions: lint, typecheck, unit tests, integration tests (Testcontainers), Gitleaks, Semgrep (OWASP rules), `pnpm audit --audit-level=high`, CycloneDX SBOM artifact, license allowlist gate (fail on unknown/AGPL/SSPL/BUSL); PR template with fields from PRD §20.4; add the CI job as a required status check on `main` protection.
Done when: CI green on main; a test PR adding a GPL-3 or unknown-license package fails the license job (AT-20); SBOM artifact downloadable.
Evidence: 2026-11-27 — CI green on main @5cb6dce (6/6 jobs: lint·typecheck·test, license gate·SBOM, dependency audit, gitleaks 0 leaks, semgrep OWASP 0 findings, ci-ok); PR #1 adding `chessground` (GPL-3.0-or-later) → license gate ✖, ci-ok ✖, merge BLOCKED (docs/acceptance-evidence/AT-20.md); artifact `sbom-cyclonedx` (CycloneDX 1.6) on main run; `ci-ok` required on `main`.

### T-005 · Docker Compose core profile
Status: done · Size: M · Mode: single · Depends: T-002
Read: ADR-000 §3–4, `docs/agent/SETUP.md` §5
Do: `infra/compose/docker-compose.yml` with profiles; core = postgres16+pgvector (one instance; init script creates DBs `lavin, keycloak, flowable, corteza, payload` with separate owner roles), valkey, nats (JetStream), keycloak; networks `edge, app, data`; healthchecks; images pinned by digest; `.env.example` without real values.
Done when: `docker compose --profile core up -d` healthy in < 10 min on a clean machine; `psql -l` shows the 5 databases with distinct owners; no image uses `latest`.
Evidence: 2026-11-27 — images removed + volumes wiped, `up -d --wait`: all 4 healthy in 314 s incl. pulls (containers ~57 s); `psql -l`: lavin/lavin_migrator, keycloak/keycloak, flowable/flowable, corteza/corteza, payload/payload (all NOSUPERUSER/NOCREATEDB/NOCREATEROLE, CONNECT revoked from PUBLIC — keycloak→lavin denied); pgcrypto 1.3 + vector 0.8.7 in `lavin`; 0 images with `latest` (all tag@sha256); valkey NOAUTH / nats Authorization Violation without creds; ports bound to 127.0.0.1 only.

### T-006 · Database migration runner
Status: done · Size: S · Mode: single · Depends: T-005
Read: `.github/instructions/database.instructions.md`, `database/migrations/0001_platform_core.sql` (header only)
Do: plain-SQL migration runner (e.g. `postgres-shift` or a 60-line script) with a `schema_migrations` table in `conf`; scripts `db:migrate`, `db:test-migrations` (fresh DB in Testcontainers); app roles: `lavin_app` (DML, INSERT-only on `logs.audit_event`), `lavin_migrator` (DDL).
Done when: `pnpm db:test-migrations` applies 0001 on an empty DB; `lavin_app` cannot UPDATE/DELETE `logs.audit_event` or run DDL (tested).
Evidence: 2026-11-27 — `pnpm db:test-migrations` (Testcontainers, pgvector 0.8.7-pg16 digest): 9/9 pass — 0001+0002 applied on empty DB, re-run no-op, edited migration rejected (checksum), lavin_app INSERT/SELECT audit ok; UPDATE/DELETE/TRUNCATE audit, CREATE/ALTER table, read conf.schema_migrations → 42501. Real stack: `db:migrate` applied 0001, 0002 (44 tables), second run "up to date"; psql as lavin_app DELETE audit → permission denied.

### T-007 · Events package (outbox/inbox)
Status: done · Size: M · Mode: single · Depends: T-006
Read: ADR-000 §3, PRD §15.3 (search "رویداد استاندارد"), migration `evnt` section
Do: `packages/events`: envelope Zod schema, `writeOutbox(tx, event)`, relay worker (poll + LISTEN/NOTIFY) → NATS JetStream with retries + jitter, `consume(consumerName, handler)` with `evnt.inbox` dedupe and dead-letter after N attempts, replay CLI.
Done when: integration tests: duplicate delivery processed once; kill relay mid-batch → no loss, no duplicate side effect (AT-13 core); DLQ row after poison message.
Evidence: 2026-11-27 — `pnpm --filter @lavin/events test:integration` 3/3 (real PG + NATS, as lavin_app): duplicate delivery → 1 side effect; relay backend terminated after 6 sends → 20 rows unpublished, new relay drains, 20 side effects / 20 distinct (AT-13 core, docs/acceptance-evidence/AT-13.md); poison → 1 dead_letter row after 3 attempts. Unit 4/4. Replay CLI: `pnpm events:replay dead-letters [consumer] | outbox <since> [until]`.

### T-008 · Keycloak realm as code
Status: done · Size: M · Mode: single · Depends: T-005
Read: ADR-003 §Identity
Do: realm `lavin` via `keycloak-config-cli`; clients `lavin-web` (confidential, PKCE), `lavin-api`, service accounts; user attribute `tenant_id` mapped to token claim; required OTP for admin roles; break-glass local user; LDAP federation config (READ_ONLY, LDAPS) with Samba AD container in a `test-ad` profile; Persian login theme (minimal RTL CSS).
Done when: login with AD test user and with local user both issue tokens containing `tenant_id`; admin without OTP cannot log in; AT-02 scenario scripted (AD container stopped → break-glass works, event logged).
Amended 2026-11-27 (owner): OTP voluntary for everyone; mandatory for admin roles only with `KEYCLOAK_ADMIN_OTP_REQUIREMENT=CONDITIONAL` → "admin without OTP cannot log in" holds with the switch on.
Evidence: `pnpm --filter @lavin/keycloak-realm test:integration` → 8/8 passed (80 s): RTL fa login page; AD user token tenant_id+groups+aud lavin-api; local user token tenant_id; default: system_admin w/o OTP logs in, password grant unauthorized_client (lavin-web, admin-cli); user opt-in OTP then enforced; service account tenant_id; switch CONDITIONAL: admin w/o OTP → enrolment, enrolled admin asked once; AT-02 Samba stopped → AD login fails, break-glass enrol→token(super_admin), password-only → OTP page, +TOTP → token, 2 LOGIN events, OTP survives realm re-apply. `docs/acceptance-evidence/AT-02.md`. Compose `test-ad` stack verified earlier (AD + break-glass logins). lint, typecheck, unit tests, events/db-migrate integration, license gate green.

### T-009 · BFF session in web app
Status: done · Size: M · Mode: single · Depends: T-008, T-002
Read: ADR-003 items 5–7, frontend instructions
Do: Next.js auth routes (login/callback/logout), server session in Valkey, `__Host-` cookie, refresh rotation, back-channel logout endpoint, CSRF protection for mutations, BFF API client that forwards the access token server-side.
Done when: Playwright: login → protected page → logout; token never present in browser JS (`document.cookie`/storage check); back-channel logout kills session within 60 s.
Evidence: `apps/web` Next.js 15 BFF (login/callback/logout/back-channel routes, Valkey sessions, `__Host-` cookies, refresh rotation under lock, CSRF, `apiFetch`). `vitest run auth.integration` 5/5 on the production realm + Valkey: opaque 43-char session cookie, tokens only server-side, one-use login record, refresh rotation (concurrent calls share one refresh; old refresh token rejected), CSRF origin+token, Keycloak back-channel logout removes the session < 60 s and forged tokens are refused, RP logout → end-session URL. Web unit 7/7; lint, typecheck, `next build`, license gate (sharp excluded) pass. Local smoke: `/` → 307 login, `/auth/login` → 303 Keycloak (PKCE S256, state, nonce) + `__Host-lavin-login` HttpOnly Secure SameSite=Lax, logout w/o CSRF 403, forged back-channel 400. Browser part 2026-11-28: `e2e/session.e2e.ts` 2/2 on the production realm (Keycloak + Samba AD) + Valkey + `next dev`: login (breakglass) → `/` → sign-out → `/` redirects to Keycloak; session cookie `__Host-` HttpOnly Secure Lax; no JWT or session id readable by script (`document.cookie`, local/session storage); admin logout → back-channel ends the session < 60 s. Full e2e 6/6 three runs in a row. Fixed on the way: OIDC config cached on globalThis was rejected across Next layers (`openid-client`/`jose`/`ioredis` now `serverExternalPackages`); home page no longer 500s when the API is unreachable; back-channel token check got 30 s clock tolerance (Docker clock ~1 s ahead failed `iat`). Web unit 10/10, auth integration 5/5, `next build`, lint, typecheck pass.

### T-010 · API skeleton + JWT validation
Status: done · Size: S · Mode: single · Depends: T-002, T-008
Read: backend instructions
Do: Fastify app with Zod type provider, JWT validation (iss/aud/exp, JWKS cache), correlation-id hook, problem+json error handler, health/readiness endpoints, OpenAPI served from Zod and diffed against `docs/api/openapi.yaml` in CI.
Done when: request without token → 401 problem+json with `correlation_id`; `/health/ready` checks DB+NATS; OpenAPI diff job runs.
Evidence: `pnpm --filter @lavin/api test` 18/18: no token → 401 application/problem+json code AUTHN_REQUIRED with correlation_id (= X-Correlation-ID header, incoming UUID reused); valid token → /me tenant_id; expired / wrong iss / wrong aud / typ Refresh / no tenant_id / unknown key / not-a-JWT → 401; rotated key accepted after 1 JWKS refetch; JWKS down → 503; 404/500 problem+json without internals; route without permission refuses to register; OpenAPI served with x-permission. `test:integration` 3/3 (Testcontainers pg16 + NATS 2.10): ready 200 {database up, nats up}; NATS stopped → 503 nats down. `pnpm openapi:diff` → "1 implemented of 35 contract operations, 0 problem(s)" (CI step added to verify job). Smoke: real Keycloak 26.8 service-account token accepted by /me; issuer host mismatch → 401. lint, typecheck (21/21), test (21/21), license gate green; audit high clean (2 moderate in testcontainers dev chain).

### T-011 · Authz engine
Status: done · Size: M · Mode: single · Depends: T-006, T-010
Read: ADR-003 §Authorization, `docs/security/README.md`, migration `auth` section
Do: `packages/authz`: load bindings (user + group + service), resolve effective permissions with scope, explicit deny wins; `requirePermission`, `scopeFilter` → SQL fragment, `fieldPolicy` serializer; Valkey cache 30 s + `authz.changed` invalidation; seed from `permission-matrix.csv`.
Done when: unit tests cover every scope type and deny; seed loads 131 permissions × 16 roles; property test: every route in OpenAPI has `x-permission` and a guard.
Evidence: `pnpm --filter @lavin/authz test` 44/44: every scope type (global/tenant/business_unit/team/assigned/own) as role-permission scope, binding scope (fixed id + relative) and max_scope clamp; deny beats allow at any scope; default deny incl. prototype keys; no org → only tenant-wide grants; scopeFilter SQL per scope, AND/OR, parameter numbering, missing column → FALSE, column-name injection rejected; field hide/mask; matrix parse 131×16, 519 cells, 24 X, SoD denies, bad rows rejected. `test:integration` 14/14 (pg16 + Valkey 8.1 + NATS 2.10): seed → 131 permissions, 16 template roles (Persian names), 519 grants, 24 denies; re-seed inserts 0 and keeps an edited grant; real table via scopeFilter as lavin_app: team (M), assigned (A, other tenant never), BU via group binding (B), no permission → nothing; content_creator X beats brand_approver B (AT-16); expired binding / disabled profile → nothing; service binding only for principal_type=service (same azp on a user token ignored); other tenant → nothing; field policy redaction; Valkey cache keeps decision, `authz.changed.v1` via outbox → relay → JetStream → consumer drops it (AT-17 path, < 60 s), TTL 1 s expiry, Valkey unreachable → Postgres decides. `pnpm --filter @lavin/api test` 65 passed (+1 skipped by design): guard 401/403 AUTHZ_DENIED/200, deny wins, user vs service principal; property test over 35 contract operations (all known x-permission; webhook op now `public`) and every served operation (x-permission known, 401 without token, 403 without permission, passes with it). `@lavin/keycloak-realm test:integration` 8/8 (service token principal_type=service + azp; user token without it). events + api integration green; lint, typecheck 21/21, test 21/21, license gate, openapi:diff (1/35, 0 problems) green; audit high clean (2 moderate dev-only). Local stack smoke (owner-authorized `.env`): `pnpm authz:seed` → 131/16/519 inserted, re-run 0/0/0; `pnpm api:dev` ready 200 {database, nats up}; real Keycloak service token for lavin-worker has principal_type=service, azp, tenant_id, aud lavin-api; /me 200 with it, 401 without; authz.changed.v1 on JetStream → API consumer → Valkey tenant generation 0→1 in 208 ms; no warn/error in API log.

### T-012 · Audit writer
Status: done · Size: S · Mode: single · Depends: T-006
Read: migration `logs` section, ADR-003 item 9
Do: `writeAudit(tx, entry)` with SHA-256 hash chain per tenant, redaction of sensitive fields, daily chain verification job, `GET /audit/events` with filters.
Done when: tampering a row in a test DB is detected by the verifier; denied requests produce `outcome=denied` rows; KPI-08 fields present.
Evidence: `pnpm test:integration --filter=@lavin/api` 6/6 (signed-token 403, KPI-08 fields, tenant/team isolation, rollback, concurrent links, redaction, tamper detection); `pnpm db:test-migrations` 9/9; API + migration unit tests 73 passed; lint/typecheck passed; OpenAPI 2/35, zero drift. Local migration and chain verification passed.

### T-013 · Org & user sync
Status: done · Size: S · Mode: single · Depends: T-011
Read: migration `orgs` section, ADR-003 §AD mapping
Do: upsert `orgs.user_profile` on login; AD group → role binding via `auth.group_role_mapping`; `/me` endpoint returning effective permissions.
Done when: AT-17: change a user's AD group, run sync → new scope effective in API within 60 s (test).
Amended 2026-11-27 (owner): also an idempotent install step that creates the `orgs.tenant` row for `LAVIN_TENANT_ID` and binds the break-glass user's profile to template role `super_admin` (tenant scope), emitting `authz.changed.v1`; test: break-glass token → granted, re-run changes nothing.
Evidence: `vitest run org.integration` 2/2 (concurrent + repeated install → 1 tenant/profile/binding/event/audit, break-glass token → `admin.audit.read` tenant + `/audit/events` 200; AT-17: Samba group change → `org:sync` → original token sees team scope + audit 403 within 60 s); authz integration 14/14; api audit+health integration 6/6; `db:test-migrations` 9/9; unit api 69, authz 44, http 1; lint, lint:deps, typecheck pass; OpenAPI 2/35, 0 drift. Local: `org:install` ×2 → already installed, `org:sync` → 0 changed.

### T-014 · RBAC acceptance tests
Status: done · Size: S · Mode: single · Depends: T-011, T-012
Read: PRD §18 AT-01, AT-08
Do: test-kit helpers to mint users with roles/teams; AT-01 (team A agent reading team B lead → 404 + audit, no leak) on a sample endpoint; AT-08 (marketing manager calling secret rotation API → 403 even if UI bug).
Done when: both tests pass in CI; evidence files `docs/acceptance-evidence/AT-01.md`, `AT-08.md`.
Evidence: `vitest run rbac.integration` 3/3: AT-01 (team A agent → team B lead 404 identical to missing lead, no title/team/assignee in body, audit denied row; manager team scope; foreign tenant 404) and AT-08 (marketing_manager PUT `/admin/secrets/call.pbx_ami_password` 403 + audit, still 403 with a mistaken system_admin binding, nothing stored). Helpers `createTestIssuer`/`createPerson` in test-kit (settings suite moved to them, 5/5). Lint, lint:deps, typecheck pass. Evidence files AT-01.md, AT-08.md. CI runs the same `pnpm test:integration` (not pushed yet).

### T-015 · Settings & secrets
Status: done · Size: M · Mode: single · Depends: T-011, T-012
Read: PRD §13 (search "Configuration Control Plane"), migration `conf` section, openapi `/admin/*`
Do: `packages/settings`: definitions registry, versioned values (draft → testing → pending_approval → active → rollback), test-action hook, dual approval for `critical`; secret store with AES-256-GCM envelope encryption (KEK from file mounted read-only), write-only API returning fingerprint; log redactor.
Done when: AT-14 at settings level (failed test keeps previous active version + audit); no API returns a secret value (test greps responses and logs).
Evidence: `vitest run settings.integration` 5/5 (AT-14: failed `channels.test_connection` → 422 SETTING_TEST_FAILED, v1 stays active, audit testing→failed outcome error, one setting.changed.v1; stale If-Match 412; rollback → new version, old one rolled_back; critical → 202, author approve 403 audited, security_admin approves; marketing/team-scoped admin 403; foreign tenant sees default; secret PUT returns only `hmac:` fingerprint, value absent from all responses, log lines, audit rows, outbox and ciphertext; `?access_token=` redacted in logs); settings unit 12; api unit 70; authz unit 44 + integration 14; api audit/health 6; org/AT-17 2 (retry after Samba start flake); `db:test-migrations` 9/9; lint, lint:deps, typecheck pass; OpenAPI 7/36, 0 drift. Local: 0005 applied, API boots (ready 200, settings 401 without token).

### T-016 · Persian design system
Status: done · Size: M · Mode: single · Depends: T-002
Read: frontend instructions, PRD §16 NFR-001..005
Do: `packages/ui` tokens + Vazirmatn (self-hosted), RTL primitives (Button, Input, Select, Dialog, Table, Tabs, Toast), `packages/i18n` (fa/en bundles, Persian normalizer, number/date formatters), `JalaliDatePicker` and calendar (day/week/month).
Done when: AT-11 Playwright test (Persian text + digits + English link render in correct order in table, card, calendar); axe shows no serious violations; Jalali⇄UTC round-trip unit tests incl. Tehran timezone edges.
Evidence: built — `packages/i18n` (Intl/ICU Jalali⇄UTC with Temporal-style DST resolution, `formatDate`/`formatJalaliMonth`/`formatNumber`, `normalizePersian`, fa/en bundles + `t()`), `packages/ui` (tokens + self-hosted Vazirmatn, Button, Input, Select, Dialog, Table, Tabs, Toast, Bidi, JalaliDatePicker, Calendar day/week/month). i18n 11/11 (leap years 1399/1403, invalid 1402/12/30, every 7h01m instant 2018–2027 round-trips, Tehran DST gap 1400/01/02 00:30 → forward, overlap 1400/06/30 23:30 → earlier, 2023 no DST); ui 8/8 (Saturday-start grid, Monday start, UTC event on the Tehran day, Jalali input parsing, server-rendered AT-11 markup: `<bdi>` around English link/title, Persian digits, `dir=rtl`); lint, typecheck, license gate (412 pkgs) pass. Browser part 2026-11-28 (Playwright + axe approved): `/styleguide` (public, sample data only) — `pnpm --filter @lavin/web test:e2e` at-11 4/4 on Chromium: table columns right→left with the URL and `۱٬۲۵۰٬۰۰۰` kept in their own LTR order, card sentence right→left around the isolated `Lavin Docs` link, calendar `فروردین ۱۴۰۴` + mixed event title + `۱۰:۰۰` in order (checked by glyph positions), axe 0 serious/critical. CI runs the e2e step.

### T-017 · App shell & admin settings UI
Status: done · Size: M · Mode: single · Depends: T-009, T-015, T-016
Read: frontend instructions, openapi `/me`, `/admin/settings*`
Do: layout with permission-aware navigation, global search placeholder hidden until implemented (no fake UI), admin settings pages generated from definitions (validate, test, approve, rollback, history).
Done when: AT-02/E2E-05 partial: admin changes a setting with test-connection and sees history; sales agent cannot see or call admin APIs.
Evidence: 2026-11-28 — `admin-settings.integration.test.ts` 2/2 (system_admin: POST /test fail/pass/422, PUT with test → active, failed test kept out, GET /versions newest-first seen by security_admin; sales_agent 403 + audited on list/versions/test/change/approve/rollback/secrets ×7); settings+lead-scoring integration 12/12; web unit 18/18 (nav: sales agent sees no admin link, team-scoped grant hidden); Playwright AT-11 5/5 incl. settings editor/history + axe 0 serious; session e2e 2/2 through the new shell; `next build` ok; lint/depcruise/typecheck clean; openapi:diff 0 problems.

### T-018 · Observability baseline
Status: done · Size: S · Mode: single · Depends: T-010
Read: ADR-000 §4
Do: OpenTelemetry SDK in api/worker/web (traces + metrics), structured JSON logs with correlation id and redaction, `obs` compose profile (collector + Prometheus + Tempo/Loki or license-approved alternative).
Done when: one request is traceable from web → api → DB → outbox → consumer by correlation id.
Evidence: 2026-12-03 — `apps/api/src/trace.integration.test.ts` 1/1: one PUT /admin/settings (web hop as `apiFetch`: `web.api` span + traceparent + X-Correlation-ID) yields spans `web.api`, `api.request`, `db.transaction`, `outbox.write`, `consumer.process` with one `lavin.correlation_id`; web→api→DB→outbox share one W3C trace id; outbox row + consumer see the same id. Live `pnpm stack:up:obs`: Collector 0.166.0 ready; same id found in Jaeger (`/api/v3/traces`, attribute filter), Prometheus `lavin_operations_total{stage,outcome}`, VictoriaLogs records with `lavin.correlation_id`/`trace_id`/`span_id`. lint/depcruise/typecheck 23/23; unit api 147 (+1 skip), web 23, worker 13, events 4, observability 2; settings+trace integration 8/8, events integration 3/3; `next build` ok; license gate 554 allowed. `pnpm audit:security`: 1 critical (eslint>cross-spawn) + 3 moderate (testcontainers>archiver), dev-only, none from OTel.

## Sprint 0 PoCs (can run in parallel after T-005)

### T-020 · PoC Corteza CRM gate
Status: done · Size: M · Mode: single · Depends: T-005
Read: ADR-001 (whole, it is short)
Do: `crm` compose profile; namespace `lavin_crm` with Lead/Account/Contact/Deal; minimal `crm-adapter` CRUD + search; custom field added in Corteza appears in adapter output; webhook → outbox; load 100k synthetic records.
Done when: report `docs/poc/corteza.md` with the 5 ADR-001 criteria measured and a go/no-go; update ADR-001 status.
Evidence: `CORTEZA_POC_RECORDS=100000 vitest run crm.integration` 4/4 on Corteza 2024.9.10 (100k leads loaded through the adapter at 1 135/s): p95 get 11 / text search 123 / team list 88 / create 27 / update 44 ms; custom field from Corteza shown without code change; team A agent → team B lead null (same as missing); projection lag max 416 ms, restart lost nothing. 2 000-record CI run 4/4; unit 5/5; lint, typecheck pass. Report `docs/poc/corteza.md` (GO with 5 conditions); ADR-001 status updated; compose profile `crm`.

### T-021 · PoC BPMN designer + Flowable
Status: done · Size: M · Mode: swarm · Depends: T-005
Read: ADR-002
Do: Flowable 7 in `bpm` profile with event listener → outbox; option A: React Flow + bpmn-moddle mini designer (start, user task, exclusive gateway, timer boundary, end) exporting BPMN XML with DI; option B: Apache KIE standalone BPMN editor; deploy both outputs to Flowable.
Done when: `docs/poc/bpmn-designer.md` compares A vs B (Flowable compatibility, RTL, bundle size, license) with a recommendation; a designed process deploys and creates a user task.
Evidence: `vitest run bpm.integration` 5/5 on Flowable 7.2 + outbox listener image: designer XML deploys, creates user task `review`, completes; timer PT2S fires → escalation task; events reach evnt.outbox exactly once via relay; listener in engine transaction (no outbox table → no instance); KIE sample refused by XSD, KIE hiring fails at start (jBPM Java scripts). bpmn unit 3/3, web unit 9/9, `next build` designer route 102 kB vs KIE BPMN editor 13.7 MB (3.27 MB gzip). Report `docs/poc/bpmn-designer.md` → option A; ADR-002 updated. Single-agent (swarm MCP unavailable).

### T-022 · PoC Bale bot webhook
Status: blocked · Size: S · Mode: single · Depends: T-007
Read: ADR-005 §Channel items 1–4
Do: minimal Bale connector: setWebhook with secret token, receive, dedupe, send text, real capability test.
Done when: AT-03 test (two identical webhooks in parallel → one message, one event); `docs/poc/bale.md` lists verified capabilities.
Evidence: `services/channel-gateway` (Bale Bot API client, webhook with secret path + constant-time secret header before parsing, idempotent inbound store + `message.received.v1`, idempotent outbound with real receipts, `pnpm bale:check`). `vitest run bale.integration` 4/4: AT-03 10 identical parallel webhooks → 1 message, 1 conversation, 1 event; 404/401/400 refusals store nothing; p95 10.8 ms; one Bot API call per client_msg_id, failed receipt without token. Unit 2/2; lint, typecheck pass. Report `docs/poc/bale.md`. BLOCKED: real capability test needs `BALE_TEST_BOT_TOKEN` (+ chat id / public webhook URL) from the owner.

### T-023 · PoC Asterisk AMI
Status: done · Size: S · Mode: single · Depends: T-007
Read: ADR-005 §CTI
Do: `cti` profile with two Asterisk 20 containers + SIPp scenarios; AMI client with reconnect; normalize call by `(pbx_connection_id, linkedid)`.
Done when: AT-05 (simultaneous calls on two PBXs, no collision) and a network-drop test with no duplicates; `docs/poc/asterisk.md`.
Evidence: `vitest run cti.integration` 3/3 (two Asterisk 20.9.3 + SIPp in Testcontainers): AT-05 5+5 simultaneous calls → 10 separate calls although all 5 linkedids collided across PBXs, one started/answered/ended event each; PBX paused 5 s → heartbeat reconnect + CoreShowChannels resync, 0 duplicates; calls ending while the gateway is away closed once by resync. Unit 9/9; lint, typecheck pass. Report `docs/poc/asterisk.md`; compose profile `cti`.

### T-024 · PoC local Persian LLM benchmark
Status: done · Size: S · Mode: single · Depends: T-005
Read: ADR-004 §2
Do: `ai` profile with Ollama (CPU); benchmark 3 candidate chat models + `bge-m3` embeddings on 50 synthetic Persian questions; record latency (CPU and, if available, GPU), quality notes, license.
Done when: `docs/poc/llm.md` with a recommended default model for CPU and for GPU.
Evidence: `bench:llm` on CPU (i7-12700H, Ollama 0.40.16), 50 Persian questions each: qwen2.5:7b 98% (TTFT p50 2.0 s, answer p50 3.1 s, 10 tok/s), qwen3:8b 90% (2.5 s / 3.8 s, 9 tok/s), phi4-mini 90% (0.6 s / 1.1 s, 18 tok/s, weak arithmetic, one stray Chinese character); all refused 5/5 out-of-context; bge-m3 recall@1 0.90 / @3 1.0, 85 ms/text. GPU not measurable (driver 546 < 550). Report `docs/poc/llm.md`: CPU default qwen2.5:7b, fast tier phi4-mini, embeddings bge-m3; GPU choice pending target hardware. Compose profile `ai` (+ gpu override). Unit 5/5.

### T-025 · Vertical slice E2E-02 (call → ticket → BPM → kanban)
Status: done · Size: M · Mode: swarm · Depends: T-011, T-012, T-021, T-023
Read: PRD §17 E2E-02, ADR-002, ADR-005 §CTI
Do: inbound test call → screen-pop event → "create ticket" → `care.ticket` + outbox → Flowable BPM-COMPLAINT-01 (severity rule, SLA timer) → task appears on support board via SSE → escalation notification → audit trail.
Done when: AT-06 and AT-07 pass; slice demo recorded in `docs/acceptance-evidence/E2E-02.md`; Sprint 0 report written (`docs/sprints/sprint-0.md`: done / evidence / risks / deviations / next).
Evidence: `vitest run slice.integration` 6/6 on Lavin DB + Flowable 7.2 (listener) + API over HTTP, each event delivered twice: screen pop (`GET /cti/calls/{id}`, other agent 404); `POST /cases` → `case.created.v1` → complaint process → card on support board via SSE; AT-07 PT1M SLA → ticket awaiting_supervisor, exactly 1 notification + 1 escalation audit; supervisor drag → 200 and Flowable task completed; AT-06 drag to published → 409 TRANSITION_REJECTED (engine refused), card unchanged, stale version 412, approved → 200; audit trail complete. Regressions: BPM 5/5, API audit/health/rbac/settings 14/14, unit api 70, events 4, bpmn 4, facade 2; lint, typecheck; OpenAPI 12/36, 0 drift. `docs/acceptance-evidence/E2E-02.md`, `docs/sprints/sprint-0.md`. Single-agent (swarm MCP unavailable).

---
## Customer process documentation

### T-026 · Customer-facing BPMN process maps
Status: done · Size: S · Mode: single · Depends: T-001
Read: PRD §§2, 3.2, 4–14, 16–17, ADR-002, ADR-004, ADR-005, backlog E07–E18.
Do: Create one simplified customer journey across channels, CRM, support, and Kanban plus one representative BPMN per subsystem. Deliver a Persian presentation and standalone images with editable BPMN sources.
Done when: the 21 files pass BPMN 2.0.2 schema and diagram import checks, each branch has an outcome, and the PDF and image bundle pass visual and integrity checks.
Evidence: 21/21 OMG schema and bpmn-moddle imports with zero warnings. Reachability and arrow routing passed. 23 rendered PDF pages visually reviewed. ZIP integrity and 22 PNGs at 2880 × 1620 verified.

## Phase F2–F6 — epics (expand each into T-tasks when its phase starts)

### T-100 · EXPAND F2: CRM (E07), BPM & Kanban (E08), Support (E09), Meetings basic (E17)
Status: done · Size: S · Mode: single · Depends: T-025
Read: `docs/backlog/epics.md` E07–E09, E17; PoC reports
Do: write T-1xx tasks in this file using the same format (≤ M each), ordered by dependency.
Done when: every feature F of those epics maps to ≥ 1 task with a runnable `Done when`.
Evidence: T-101…T-124 below. Map: E07 F1→T-103,T-104 · F2→T-105 · F3→T-106 · F4→T-107 · F5→T-108 · F6,F7→T-109 · F8→T-110 · F9→T-111 · F10→T-112 · F11→T-101,T-102; E08 F1→T-021 (done) + T-101 · F2→T-101,T-118 · F3→T-113,T-114 · F4→T-115 · F5→T-116,T-117 · F6→T-114,T-118 · F7→T-119; E09 F1→T-120 · F2→T-121 · F3→T-122 · F4→T-123; E17 F1→T-124. Owner decisions flagged in T-102 (schema), T-110 (PDF lib), T-112 (mail libs), T-116 (dnd-kit, Playwright), T-124 (Jitsi).

### T-101 · Worker runtime: relays and consumers
Status: done · Size: M · Mode: single · Depends: T-025, T-020
Read: ADR-002 §5, ADR-001 §4, `packages/events`, `services/workflow-facade/src/relay.ts`, `docs/sprints/sprint-0.md` §3
Do: `apps/worker` runs the Flowable `lavin_outbox` relay, the outbox→NATS relay, the slice consumers (task-projector, support-starter, support-sla) and the Corteza projector loop, each with backoff, graceful shutdown and `/health`; config from env + secret refs.
Done when: integration test kills the worker mid-batch and restarts it → no lost and no duplicate events (counts per event id); KPI-03 measured: engine event → board task p95 < 5 s over 100 tasks.
Evidence: `apps/worker` (`pnpm worker:dev`; jobs engine-relay, outbox-relay, task-projector, support-sla, support-starter, crm-projector when `CORTEZA_API_URL`; `/health` 200/503); consumers moved out of the API process (`backgroundConsumers` in `@lavin/api`); `startRelay` `onBatch` hook; test-kit `startFlowable`. `apps/worker/src/worker.integration.test.ts` on Flowable 7.2 + NATS (auth) + migrated PG: 4/4 pass (3 runs). 300 instances → worker process SIGKILLed at 51/300 relayed and 48 tasks; restarted worker → evnt.outbox ids = engine ids (each ×1), 300 board tasks (one per Flowable task), task-projector inbox = engine ids, NATS stream messages = outbox rows (no double publish). **KPI-03: p50 1973 ms, p95 2060 ms, max 2085 ms** over 100 tasks (< 5 s). Graceful stop < 10 s. Unit 8/8; lint, lint:deps, typecheck green; facade + slice integration re-run after the refactor.

### T-102 · `sale` schema and CRM projection tables
Status: done · Size: S · Mode: single · Depends: T-101
Read: ADR-001 §4, AGENTS.md §5, `services/crm-adapter/src/projector.ts`
Do: ADR + owner approval for the reserved `sale` schema (stop and ask first); migration for `sale.crm_record`, `sale.crm_cursor` with `tenant_id`; reconciliation job comparing Corteza counts per module and re-syncing gaps.
Done when: `pnpm db:test-migrations` passes on a fresh DB; a forced projection gap (rows deleted) is repaired by reconciliation in one run (test).
Evidence: Owner approved `sale` 2026-11-27 → ADR-006; migration `0006_add_sale_projection.sql` (`sale.crm_record` PK tenant/entity/record, `sale.crm_cursor` PK tenant/name, lavin_app DML). `pnpm db:test-migrations` 10/10 on a fresh DB (migration list now read from the folder; new privilege check on `sale`); local DB migrated. Projector keyed by tenant (`ProjectionTarget`), `reconcileEntity` (Corteza `incTotal` count vs projection, full re-read on mismatch), worker job `crm-reconcile` every 15 min. `crm.integration.test.ts` on Corteza 2024.9.10 with the real migration: 5/5; T-102 case deletes 50 projected rows → one `reconcileEntity` run → `resynced`, Corteza 2000 = projection, the same record ids are back; next run `resynced: false`.

### T-103 · Corteza adapter hardening
Status: done · Size: M · Mode: single · Depends: T-102
Read: `docs/poc/corteza.md` conditions 1–5
Do: least-privilege Corteza role limited to `lavin_crm` + token refresh stored in `conf.secret_ref`; optimistic concurrency on update (revision → 412); batched projector (multi-row upsert per page) writing `crm.<entity>.changed.v1` in the projection transaction.
Done when: integration: the service account cannot list another namespace (Corteza refuses); two concurrent updates → one succeeds, one 412; 100k-record initial projection < 120 s; each change emits exactly one event.
Evidence: `provision.ts` (role `lavin-crm-service`: deny all namespaces, allow `lavin_crm`; bot user; client-credentials auth client; idempotent) + `pnpm crm:setup` (secret → conf.secret_ref `crm.corteza.client_secret`); `token.ts` (2 h tokens renewed in memory); `lock.ts` + `repository.update({ fields, revision })` → `CrmConflictError`; batched `projector.ts` + `writeOutboxBatch`; reversible ids `ids.ts`; worker uses `CORTEZA_CLIENT_ID`. `crm-hardening.integration.test.ts` on Corteza 2024.9.10: 3/3 — service account: own namespace 1, `other_crm` invisible, GET/search there → "not allowed"; two concurrent updates with one revision → 1 ok + 1 `CrmConflictError`, stale retry refused; 30 leads → exactly one event per change (`created`, `created+updated`, `created+deleted`), full re-read adds none. `crm.integration.test.ts` on the service account: 2 000 records 5/5; **100 000 records 5/5, initial projection 68 s** (was 464 s), get p95 13 ms, search p95 157 ms, update p95 54 ms, lag max 425 ms. Unit 9/9.

### T-104 · Leads API on Corteza
Status: done · Size: M · Mode: single · Depends: T-103
Read: openapi `/leads`, `/leads/{id}`; PRD §14.2; `services/crm-adapter`
Do: `apps/api` module `crm`: GET/POST `/leads`, GET/PATCH `/leads/{id}` (If-Match) through `CrmRepository`; scope + field policy (`crm.contact` redactions), audit, Zod, problem+json.
Done when: AT-01 re-run on the real `/leads/{id}` (team B lead → 404 + audit); allow/deny/cross-team tests per endpoint; `pnpm --filter @lavin/api openapi:diff` 0 problems.
Evidence: `apps/api/src/modules/crm` (GET/POST `/leads`, GET/PATCH `/leads/{id}`; lead id = reversible UUID, ETag = revision, If-Match, `application/merge-patch+json`; `crm.contact` field policy; audit + `lead.created.v1`), wired in `server.ts` when `CORTEZA_API_URL` + `CORTEZA_CLIENT_ID` (+ `LAVIN_TENANT_ID`) are set. Adapter: lead fields per contract (`ensureCrmSchema` adds missing fields), `list` with filters + cursor, business-unit scope (`bu_id`), nullable team; Corteza test stack moved to test-kit (`startCorteza`). `crm.integration.test.ts` (API) on Corteza + real matrix: 5/5, 2 runs — AT-01: team B lead → 404 + 1 denied audit row; POST 201 (owner/team from caller, Persian name/digits normalized) / 403; GET 200 / 403 / 404; list scoped (manager: team, agent: own), filter, cursor; masked phone for agents; PATCH 200 + ETag / stale 412 / team B 404 / 403 / no assign 403 / no If-Match 400. `pnpm --filter @lavin/api openapi:diff`: 16/36 implemented, **0 problems**. Unit: API 74, crm-adapter 10. crm-adapter integration 8/8 (gate 2 now adds `region`, since `utm_*` are standard fields). One run of the new test hit a Windows-only Vitest worker crash (0xC0000409, libuv); not reproduced in the next 2 runs.

### T-105 · Lead intake: sources, UTM, consent
Status: done · Size: S · Mode: single · Depends: T-104
Read: PRD SALE-001 (search), migration `cust.consent`
Do: multi-source intake (web form, API, channel, import) with `source`, `utm_*`, `consent_id`; `Idempotency-Key` stored in `evnt.idempotency_key`; Persian normalization at the boundary.
Done when: same Idempotency-Key twice → one lead; marketing source without consent → 422; UTM fields round-trip (tests).
Evidence: `modules/crm/intake.ts` (one intake path for form/API/channel/import by `source`; marketing intake = source website/form/webchat or campaign/UTM → needs `consent`, else 422 `CONSENT_REQUIRED`), `idempotency.ts` (key claimed in `evnt.idempotency_key` before the Corteza write; same body → 200 with the current lead; other body → 409 `IDEMPOTENCY_KEY_REUSED`; running → 409 `IDEMPOTENCY_IN_PROGRESS`; only `lead_id` stored), new `modules/consent` (`recordConsent` into `cust.consent`); Persian normalization of names/phone/email at the boundary. `lead-intake.integration.test.ts` on Corteza: 4/4 — key twice → one lead (201 then 200 same id), key + other body → 409; two concurrent requests with one key → one 201 + one 200/409, one lead; form / campaign / UTM without consent → 422; with consent → `cust.consent` (marketing, granted, channel form, evidence) linked; UTM five parts round-trip (incl. Persian text). T-104 suite re-run on the shared `test-support/crm.ts`: 5/5. openapi:diff 0 problems; API unit 74.

### T-106 · Duplicate detection and merge with rollback
Status: done · Size: M · Mode: single · Depends: T-105
Read: PRD SALE-002, E07 AC
Do: E.164 normalization for Iranian numbers, candidate detection (phone/email/name similarity), `POST /leads/{id}/merge` returning `merge_id`, rollback restoring both records; never auto-merge.
Done when: `09121234567` and `+989121234567` reported as candidates and not merged automatically; merge then rollback restores both records and their links (test); audit rows for both actions.
Evidence: `@lavin/i18n` `normalizeIranPhone`/`nationalIranPhone` (intake stores E.164); `modules/crm/duplicates.ts` (candidates in the caller's scope: phone E.164 or national 0.95, email 0.9, same name 0.6; on POST and GET by id; never merged automatically); `merge.ts`, `merge-log.ts`, `rollback.ts`, `merge-routes.ts` (`POST /leads/{id}/merge` → `merge_id`; `POST /leads/merges/{id}/rollback`, added to the contract); migration 0007 `sale.lead_merge` (ADR-006 amendment) with snapshot + moved task links; tasks module `relinkTasks`/`restoreTaskLinks`; adapter `remove`/`restore` (Corteza undelete; service role gains `undelete`). `lead-merge.integration.test.ts` on Corteza: 3/3 — `09121234567` and `+989121234567` reported as candidates (0.95) both ways, both leads stay; merge (agent 403, team B manager 404) → kept lead takes email/company, merged lead 404, its task points to the kept lead; rollback → kept lead back to its pre-merge fields, merged lead readable again with its data, task back on it, second rollback 409; audit `crm.lead.merge` + `crm.lead.merge_rollback`, events `lead.merged.v1` + `lead.merge_rolled_back.v1`; unmergeable field → 422. T-104/T-105 suites 9/9; `db:test-migrations` 10/10; local DB migrated (0007); openapi:diff 18/37, 0 problems; unit i18n 13, API 75, crm-adapter 10.

### T-107 · Accounts, contacts and Timeline 360
Status: done · Size: M · Mode: single · Depends: T-104
Read: PRD SALE-003, openapi `/contacts/{id}/timeline`
Do: Account/Contact endpoints via the adapter; timeline aggregating calls, cases, messages, deals and meetings from projections, each item scope-checked.
Done when: timeline returns items from ≥ 3 sources in time order; items outside the caller's scope are absent (cross-team test).
Evidence: Account/Contact list/read/create/PATCH endpoints use `CrmRepository` (Corteza scope, ETag/If-Match, normalization, audit + `account|contact.created.v1`); Timeline 360 merges scoped message/call/deal/task(case/appointment projection)/case rows, type filter + cursor, newest-first. `timeline.integration.test.ts` on Corteza+Postgres 4/4: 5 source types, exact time order, team-B items/contact absent (404), endpoint allow/deny/cross-team; `@lavin/api` unit 83 passed + 1 skipped, `@lavin/crm-adapter` unit 10/10; lint + dependency graph clean; typecheck 22/22; openapi:diff 27/45, 0 problems.

### T-108 · Rule-based lead scoring
Status: done · Size: S · Mode: single · Depends: T-104
Read: PRD SALE-004, `packages/settings`
Do: scoring rules as a versioned setting (validate, test, approve), score recomputed on lead events, manual override with reason + audit.
Done when: activating a new rule version re-scores affected leads within 60 s; rollback of the rule restores previous scores on the next run; override survives re-scoring and is audited.
Evidence: `lead-scoring.integration.test.ts` 5/5 on Corteza, PostgreSQL and JetStream. Invalid rules and failed examples are refused. A second approver activates rule versions, scores change 20→50→20 within the 55 s poll window, and the manual 91 survives with an audited reason. Create/edit events update scores, clearing requires a reason, and replay after an interruption does not write the score twice. Related API integrations 15/15, CRM adapter integrations 8/8, scoped units 113 passed/1 skipped, lint clean, typecheck 22/22, OpenAPI diff 0 problems.

### T-109 · Pipelines, stage guards and deal kanban
Status: done · Size: M · Mode: single · Depends: T-104, T-113
Read: PRD SALE-005/006, openapi `/deals/{id}/transitions`
Do: multiple versioned pipelines; `POST /deals/{id}/transitions` with guard rules; `deal.stage_changed.v1` carrying `aggregate_version`; deal board reusing the task board API pattern.
Done when: illegal stage jump → 409 with reason; consecutive transitions emit increasing `aggregate_version`; deals on pipeline v1 keep working after v2 is published (tests).
Evidence: `deals.integration.test.ts` 4/4 on Corteza + PostgreSQL: jump new→won and lost without reason → 409 `TRANSITION_REJECTED` with `stage_jump_not_allowed`/`lost_reason_required` (audited refusal codes, no events), stale → 412, other team 404, no permission 403; new→qualified→proposal(note)→won emits `deal.stage_changed.v1` at 3 strictly increasing `aggregate_version`s + `deal.won.v1`, stage history in the audit trail; after v2 (qualified removed) a v1 deal still moves to `qualified`, a v2 deal gets `unknown_stage`, board shows both with per-version `allowed_targets`. Related API integrations 27/27 (7 files), CRM adapter integrations 8/8, units api 94/1 skipped + settings 12 + crm-adapter 10 + guards 4, lint clean, typecheck 22/22, lint:deps clean, OpenAPI diff 0 problems.

### T-110 · Quotes and contracts with Persian PDF and signed link
Status: done · Size: M · Mode: single · Depends: T-109, T-118
Read: PRD SALE-008, ADR-002 (BPM-QUOTE-01)
Do: quote templates, Persian PDF (RTL shaping, Vazirmatn embedded), approval through BPM-QUOTE-01, signed customer link (≤ 7 days, single use for acceptance). Chromium via playwright-core approved by owner.
Done when: generated PDF text extracts in correct Persian order (test); quote needs BPM approval before sending; expired or reused link → 410.
Evidence: PDF slice: worker sales-document-pdf.integration.test.ts 1/1 (embedded font and exact extracted Persian text); worker unit 13/13, lint, typecheck 23/23, license and security gates passed (2 moderate advisories). Discount rules: admin form uses versioned DMN and existing two-person deployment. Workflow integration 6/6 including custom fractional threshold in Flowable, source access isolation and self-approval denial. Corteza adapter integration 5/5 (including quote/contract metadata team scope), adapter units 10/10, API units 140 passed/1 skipped, settings units 15/15, lint and typecheck 23/23. Signature and log redaction tested. Final worker Vitest integration: sales-document-pdf 1/1 and sales-delivery 3/3 (real Corteza, Flowable and migrated PostgreSQL; manager gate, cross-team and role denials, PDF delivery, simultaneous acceptance 204/410, expiry 410, revised version approval). pnpm lint passed, typecheck 23/23, affected unit suites 185 passed/1 skipped, openapi:diff 0 problems, db:migrate up to date.

### T-111 · Funnel and win/loss reports
Status: done · Size: S · Mode: single · Depends: T-102, T-109
Read: PRD SALE-009
Do: SQL/materialized views over the `sale` projection; `/reports/sales/funnel` and win/loss with scope.
Done when: report numbers equal a hand-computed fixture; a user sees only their scope's figures.
Evidence: 2026-11-28 `vitest run deal-reports.integration` 4/4 (hand-computed funnel + win/loss for team manager; agent/other-team manager see only their deals; outsider 403; field policy hides amounts); `deal-report.test.ts` 5/5 (pinned-version weighting, lost-reason order); `pnpm lint`, `pnpm typecheck`, `pnpm test --filter @lavin/api` green; `pnpm openapi:diff` 40/54, 0 problems; local DB migrated to 0009.

### T-112 · Email connector (SMTP/IMAP) and unsubscribe
Status: done · Size: M · Mode: single · Depends: T-104
Read: PRD SALE-012, ADR-005 §Channel 2
Do: email driver via settings secret refs; outbound via outbox, inbound via IMAP into the inbox model; signed unsubscribe link. Mail libraries and a test mail server container are not chosen: ask the owner first.
Done when: send and receive against a test mail server (integration); after unsubscribe no marketing mail is sent to that address (test).
Evidence: 2026-11-28 `pnpm --filter @lavin/channel-gateway test:integration` 9/9 on PG16 + GreenMail 2.1.15 — email 5/5: `message.send.requested.v1` → one SMTP mail for 3 deliveries (same event ×2 + same `client_msg_id`), receipts queued→sent; SMTP 421 then consumer retry → queued→failed→sent, 2 SMTP calls; IMAP poll stores 1 (Persian subject/body, attachment metadata, one `message.received.v1`), re-poll 0, resent copy with the same Message-ID → duplicate; marketing without opt-in → `suppressed`, nothing delivered; opt-in → campaign with body link + `List-Unsubscribe`/`-Post` One-Click, forged token 404, GET changes nothing, one-click POST ×2 → one opt-out row, next campaign `suppressed` and absent from the mailbox while a service mail still arrives; Bale 4/4. Unit: channel-gateway 6/6 (token tamper/foreign alias/key, limiter), api 111 (+1 skipped), i18n 13; api `lead-intake` + `case` integration 9/9 (`recordConsent` gained `address`). Migration 0012 suite 10/10, local DB migrated. `pnpm lint` (incl. lint:deps), `pnpm typecheck` 22/22, `pnpm audit:licenses` (MIT-0 allowed), `pnpm audit:security` 2 moderate / 0 high.

### T-113 · BPM definition lifecycle API
Status: done · Size: M · Mode: single · Depends: T-101
Read: ADR-002 §6, `packages/bpmn`, `docs/poc/bpmn-designer.md` follow-ups
Do: `/workflows/definitions*` per contract: draft (designer save), validate, simulate (dry run with sample variables), approve (`bpm.definition.deploy`, second approver), deploy to Flowable, rollback to a previous version; audit each step; designer page saves drafts and submits.
Done when: deploy without approval → 202 pending; second approver deploys and a new instance uses it; rollback redeploys the previous version; simulate reports the path for given variables (tests).
Evidence: `workflow-definitions.integration.test.ts` 4/4 through HTTP on PostgreSQL and Flowable 7.2: draft scope, exact dry-run branch, 202 request and idempotent replay, distinct approver, v1→v2→v1 for new instances, audit and exactly three deployment outbox rows. All four new routes verified for deny and cross-tenant access. Designer saves and submits through BFF. Migration 0008 applied locally and migration suite 10/10. Scoped units 117 passed/1 skipped, lint clean, typecheck 22/22, Next production build, OpenAPI 34/49 with 0 problems, license audit passed, security audit passed with 2 moderate and 0 high/critical after the targeted PostCSS override.

### T-114 · DMN decision tables
Status: done · Size: M · Mode: single · Depends: T-113
Read: ADR-002 §6 (DMN), PRD §10
Do: decision-table editor with dmn-moddle (named in ADR-002); DMN deploy via the facade; tables `lead-routing`, `complaint-severity`, `discount-approval`; complaint process takes its SLA from `complaint-severity`.
Done when: complaint with severity `critical` gets the critical SLA, `low` gets the low SLA (Flowable integration); an invalid table is refused at validate.
Evidence: `packages/bpmn` `dmn.ts` (table model, validation, DMN 1.3 XML via `dmn-moddle` 12.2.1, MIT), `dmn-import.ts`, `dmn-evaluate.ts`, tables `complaintSeverity()`/`leadRouting`/`discountApproval` (`decisions.ts`), decision task (`businessRuleTask` → `serviceTask flowable:type="dmn"`) + timer `${slaDuration}`; complaint process takes its SLA from `complaint-severity` (case `severity` → starter variable). Facade deploys DMN via `/dmn-api/dmn-repository/deployments` (process API refuses `.dmn`) + `timers()`. Workflows API validate/simulate/deploy for `kind: dmn`. Web `/admin/bpm/decisions` table editor (save → validate → simulate → deployment request), designer palette gains the decision task. `workflow-definitions.integration.test.ts` on Flowable 7.2: 5/5 — broken table → 422 `INVALID_DMN`; DMN + complaint BPMN deployed with two approvers; timer `dueDate − createTime`: `critical` 60 min, `low` 3 days, unknown → medium 1 day. E2E-02 slice 6/6 with SLA from DMN; facade integration 6/6; unit bpmn 13, API 87, web 10; lint, lint:deps, typecheck 22/22, license gate, `next build` green.

### T-115 · User-task forms
Status: done · Size: M · Mode: single · Depends: T-113, T-016
Read: E08.F4, frontend rules
Do: JSON Schema per user task → RTL form (packages/ui) on the task card; the server validates `form_data` against the schema before completing the Flowable task.
Done when: invalid form → 422 and the Flowable task stays open; valid form completes it with typed variables (integration).
Evidence: 2026-11-28 `vitest run task-form.integration` 1/1 (real Flowable 7.2: invalid → 422 FORM_INVALID with field paths, task `approve` still open, card version unchanged, transition `rejected/form_invalid`; valid → 200, next task `publish`, variables string/localDate/long/double/boolean + outcome); slice+case integration 11/11 (AT-06/AT-07 unchanged); settings 15, ui 10, api 122, web 18 unit; Playwright AT-11 5/5 incl. axe with the form on /styleguide; lint, typecheck, openapi:diff 0 problems; local DB migrated 0016.

### T-116 · Kanban board UI
Status: done · Size: M · Mode: single · Depends: T-009, T-016, T-101
Read: frontend rules (dnd-kit), ADR-002 §4, `apps/api/src/modules/tasks`
Do: board page with columns, swimlanes, WIP limits (server-enforced), SSE live updates, optimistic drag with rollback on 409/412, saved views. dnd-kit and Playwright need owner approval first.
Done when: Playwright AT-06 UI test (illegal drag rolls back with the reason shown); WIP limit exceeded → 409; axe without serious violations.
Evidence: 2026-11-28 Playwright `pnpm --filter @lavin/web test:e2e` 8/8 incl. `e2e/at-06.e2e.ts` (real realm login, Flowable 7.2 + API in-process: drag awaiting → published refused, reason "فرایند این انتقال را مجاز نمی‌داند…" shown, card back; → approved kept; next task "انتشار" via SSE; axe 0 serious/critical); `vitest run board.integration` 3/3 (WIP limit 1 → second move 409 TRANSITION_REJECTED/wip_limit_reached, card unchanged; board list, swimlane, lane_names; saved views owner-only, 409 duplicate, 404 other user); task-form, slice, case integration 15/15 total; unit api 126, web 21, ui 10, i18n 13; lint, typecheck, openapi:diff 0 problems; audit:licenses ok; audit:security 2 moderate (known); local DB migrated 0017.

### T-117 · Board extras
Status: done · Size: M · Mode: single · Depends: T-116
Read: E08.F5
Do: checklist, attachments (size/type checks, signed URLs ≤ 5 min), subtasks, dependencies, mentions (notifications), bulk operations with per-card authz.
Done when: dependency cycle refused; oversized attachment → 413; mention creates one notification; bulk transition skips cards the user may not move and reports them (tests).
Evidence: 2026-11-29 — integration board-extras 7/7 (cycle direct/indirect/self → 409, terminal column blocked by open dependency, cross-scope link 404, one notification per mention, bulk transition moves allowed + reports skipped), attachment 6/6 (signed URL ≤ 5 min after authz, oversized → 413 incl. chunked HTTP, type/signature 415, AV pending/infected/revoke), files store 1/1; regressions board/task-form/notification/slice 13/13; unit api 137 + settings 15 + files 5 + worker 13; typecheck/lint/depcruise ✔; openapi:diff 0 problems; audit:licenses ✔; audit:security 2 moderate (unchanged).

### T-118 · P0 processes and external worker
Status: done · Size: M · Mode: single · Depends: T-113, T-114
Read: ADR-002 §7, PRD §10 P0 processes
Do: BPM-LEAD-01, BPM-QUOTE-01, BPM-AI-CHANGE-01 designed with the Lavin designer (`workflows/bpmns`), harden CONTENT-01/COMPLAINT-01; service tasks via the Flowable external worker in `apps/worker` calling the Core API with a service principal.
Done when: each process deploys and passes a scripted happy path and one rejection path (integration); a failing service task retries and ends in an incident, not a silent stop.
Evidence: designer models `packages/bpmn/src/processes.ts` (BPM-LEAD-01: lead-routing DMN → `lead.assign` → follow-up + 1-day escalation → `lead.status` → qualified/disqualified; BPM-QUOTE-01: draft → discount-approval DMN → manager approval → dispatch → customer answer; BPM-AI-CHANGE-01: golden-set eval → owner approval → staged release → monitor → rollback) and hardened `samples.ts` (COMPLAINT-01: customer confirmation, not confirmed → reopened; CONTENT-01: revision returns to approval; keys `BPM-*`); new node `serviceTask` (external-worker topic) in model/XML/importer/designer; `workflows/bpmns/*.bpmn20.xml` + `workflows/dmn/*.dmn` via `pnpm workflows:export` (drift test). Facade `externalWorkerClient` (acquire/complete/fail/deadLetters) + `endEvents`; worker `external-jobs.ts`, `handlers.ts`, `core-api.ts`, `service-token.ts`, config `CORE_API_URL`. `apps/worker/src/p0-processes.integration.test.ts` on Flowable 7.2 + Corteza + Core API over HTTP: 6/6 — QUOTE accepted / rejected, AI-CHANGE released / rejected, COMPLAINT reopened→closed / rejected, CONTENT revise→published / illegal publish refused; LEAD-01 through the worker as `lavin-worker`: owner assigned + `qualified` / `disqualified` on the Corteza lead; unknown lead → 3 attempts with backoff → dead-letter job on `assign` with `Core API GET /leads/… → 404`, process not ended. Re-runs: E2E-02 slice 6/6, workflows 5/5, T-101 worker 4/4, facade 6/6; unit bpmn 16, api 87, worker 13, web 10, facade 2; lint, lint:deps, typecheck 22/22.

### T-119 · Lead time and cycle time reports
Status: done · Size: S · Mode: single · Depends: T-117
Read: E08.F7
Do: reports from `task.transition` timestamps per board/column/team, scoped.
Done when: numbers equal a fixture; cross-team data hidden.
Evidence: flow-report.integration.test.ts 4/4 (fixture, team isolation, forbidden role, invalid period/board); API unit 138 passed, 1 skipped; lint passed, typecheck 23/23, openapi:diff 0 problems.

### T-120 · Case lifecycle
Status: done · Size: S · Mode: single · Depends: T-101
Read: E09.F1, `apps/api/src/modules/support`, `docs/acceptance-evidence/E2E-02.md`
Do: case statuses, assignment (`support.case.assign`), `GET /cases/{id}` with scope, close with consent/recording reference.
Done when: E2E-02 close path passes; cross-team case → 404 + audit; closing a case completes or cancels its BPM instance consistently.
Evidence: 2026-11-28 `vitest run case.integration` 5/5 on real PG + Flowable (scoped GET 404 + denied audit ×2; assign 403/404/409/412/200; resolved case closed with consented recording → instance ends at `closed`; open case closed → instance deleted `case_closed`; closed before start → no instance); `slice.integration` 6/6; api unit 104 pass; typecheck/lint/depcruise clean; `openapi:diff` 0 problems; local DB migrated 0010.

### T-121 · SLA policies on the Jalali working calendar
Status: done · Size: M · Mode: single · Depends: T-120, T-114
Read: E09.F2, migration `care.sla_policy`, `orgs.work_calendar`, `packages/i18n`
Do: SLA due dates in business hours (tenant time zone), Fridays and Jalali holidays (Nowruz etc.) skipped; the BPM timer uses the computed due date.
Done when: unit tests with known dates (e.g. a case opened before Nowruz) give the expected due instant; the complaint timer fires at the computed time (integration with a short policy).
Evidence: `modules/support/sla.ts` (`businessDueAt`: tenant time zone, work week/hours, official solar holidays + calendar `holidays`, `PnD` = working days) + `sla-due.ts` (`slaDueHandler`, calendar from policy → tenant → default, start = case `created_at`); migration 0011 `orgs.work_calendar.official_holidays` (local DB migrated); BPM-COMPLAINT-01: DMN → service task `due` (topic `sla.due`) → timer `timeDate ${slaDueAt}` (`packages/bpmn` timer `dueDate`, designer field); worker runs `sla.due` whenever Flowable is configured. Unit `sla.test.ts` 7/7 (case opened 1403/12/28 16:00 + P1D → 1404/01/05 16:00 past 29 Esfand, weekend, Nowruz 1–4; lunar holiday; DST 1400 + 15 Khordad; closing-time edge; 24/7 calendar). Integration on Flowable 7.2: slice 6/6 (AT-07 timer due = case `created_at` + 1 min on the 24/7 calendar, escalation audit ≥ due), `workflow-definitions` 5/5 (DMN `PT1H`/`P3D`/`P1D` reach `sla.due`, timer dueDate = `slaDueAt`), case 1 file green, worker integration 10/10 (P0 complaint via `sla.due`, `/health` lists `external:sla.due` + `support-closer`). Unit api 111, bpmn 16, worker 13, web 10; lint, lint:deps, typecheck 22/22.

### T-122 · Escalation notifications
Status: done · Size: M · Mode: single · Depends: T-121, T-112
Read: E09.F3, ADR-005 §Channel 4
Do: notification service consuming `notification.requested.v1`: in-app (SSE), email, Bale; per-channel retries; user preferences.
Done when: one escalation → exactly one notification per channel even with duplicate events; a failing channel retries without blocking the others (tests).
Evidence: 2026-11-28 — `pnpm lint` (eslint + dependency-cruiser: 0 violations), `pnpm typecheck` 22/22, `pnpm test` 22/22 tasks, `pnpm openapi:diff` 0 problems (48 of 62 implemented). `apps/worker` `notification.integration.test.ts` 2/2 (PG + NATS + GreenMail + fake Bale; same escalation published twice → supervisor A: in_app/email/bale 1 each, B: in_app/email 1 each, outsider none, 3 send requests; emails delivered while Bale returned 429, then Bale sent once after retries; later duplicate changes nothing; ran twice green) + `worker.integration.test.ts` 4/4. `apps/api` `notification.integration.test.ts` 3/3 (SSE, own-only list/read: other user 404, service 403, no token 401, preference validation). channel-gateway unit 6/6 + integration 9/9 after the shared claim refactor. Local DB migrated to 0013.

### T-123 · CSAT through an allowed channel
Status: done · Size: S · Mode: single · Depends: T-120, T-122
Read: E09.F4, consent model
Do: after close, CSAT request through the case's source channel only with consent; store the 1–5 answer.
Done when: closed phone case with consent → CSAT via the consented channel; without consent nothing is sent (tests).
Evidence: 2026-11-28 `vitest run csat.integration` 4/4 on PG16 (migration 0014): closed phone case + granted service/email consent → one `care.csat_request` + one `message.send.requested.v1` (email, purpose service, client_msg_id = request id), redelivery and a second close add nothing; reply `۴` with quoted text → `care.ticket.csat = 4` + audit, non-score text / other address ignored, a later `1` changes nothing; no consent, withdrawn contact consent, Bale consent on an email case → `skipped no_consent`, nothing sent; Bale consent without `notify.bale_account` → `skipped no_account`. `case` + `notification` integration 8/8; api unit 116 (+1 skipped), i18n 13, worker 13; `pnpm lint` (incl. lint:deps) and `pnpm typecheck` 22/22 pass; local DB migrated to 0014.

### T-124 · Meetings with Jitsi and JWT
Status: done · Size: M · Mode: single · Depends: T-107
Read: E17.F1, ADR-000 §4 (Jitsi)
Do: `meet` compose profile (Jitsi images: ask the owner before adding the containers); the API mints room JWTs for users with `meeting.room.join` and invited customers; meetings are created from a lead/deal and shown in the timeline.
Done when: user without the permission → 403 for a token; an invited customer's token works only for that room and expires; the meeting appears in the contact timeline (tests).
Evidence: 2026-11-28 `vitest run meeting.integration` 4/4 on Corteza 2024.9.10 + PG16 (migration 0015): deal meeting → `meeting.created.v1`, shown in `GET /contacts/{id}/timeline?types=meeting`; other team → 404 on read/token/create (2 denied audits); unknown user invitee 422; user without `meeting.room.join` → 403; user token HS256 (iss lavin, aud jitsi, sub meet.jitsi) with `room` = this meeting only, invalid before nbf (start − 15 min), creator moderator; customer link names the invitee, room only this meeting, exp = end + 30 min and rejected after it; user invitee / other team → 404; ended meeting → 409. Timeline integration 4/4; migrations 10/10; api unit 120 (+1 skipped); `pnpm openapi:diff` 52/66, 0 problems; `pnpm lint` (incl. lint:deps) + typecheck pass. Real stack `pnpm stack:up:meet` (jitsi stable-11031 ×4): Prosody BOSH SASL with a token of the same claims — valid → success, wrong secret → `Invalid signature`, expired → `Not acceptable by exp`. Local DB migrated to 0015.

### T-200 · EXPAND F3: Channels & Inbox (E10), CTI (E11)
Status: done · Size: S · Mode: single · Depends: T-100 (F2 done)
Read: `docs/backlog/epics.md` E10–E11, ADR-005, `docs/poc/bale.md`, `docs/poc/asterisk.md`
Do: write T-2xx tasks in this file using the same format (≤ M each), ordered by dependency.
Done when: every feature F of those epics maps to ≥ 1 task with a runnable `Done when`.
Evidence: 2026-12-03 — F2 end-of-epic suite: lint/typecheck ok, unit 23/23 packages, integration all packages green (api 97, worker 16 after updating the stale job list for csat/sales consumers, authz 14, channel 9, crm 10, cti 3, migrate 10, events 3, files 1, web 5, workflow 6, realm 8), license gate ok. T-201…T-219 below. Map: E10 F1→T-201,T-202 · F2→T-203 · F3→T-022 (blocked: real check) + T-204 · F4→T-205 · F5→T-112 (done) + T-206 · F6→T-208 · F7→T-209,T-210 · F8→T-207 · F9→T-211 · KPI-09→T-212; E11 F1→T-213 · F2→T-214 · F3→T-215 · F4→T-216 · F5→T-217 · F6→T-218 · F7→T-219. AC: AT-03→T-022/T-204 · AT-04→T-204,T-205 · AT-13→T-204 · AT-14→T-202 · AT-05→T-023/T-213 · AT-18→T-218 · §9.3→T-214. Owner decisions flagged in T-203 (Telegram reachability), T-205 (Rubika test bot), T-208 (widget delivery), T-210 (inbox UI scope), T-216 (originate AMI account), T-218 (retention defaults).

### T-201 · Channel connector framework, capability matrix and health
Status: done · Size: M · Mode: single · Depends: T-112, T-122
Read: ADR-005 §Channel 1, 2, 6; PRD §8.1 (search); `services/channel-gateway/src`
Do: one `ChannelConnector` contract (§8.1 methods; missing capability → `UNSUPPORTED_CAPABILITY`); move the Bale and email drivers behind it; `chnl.account.capabilities` with `verified_at` per capability (unverified = off); `health` per account into `chnl.account` status; worker job runs health checks.
Done when: Bale and email integration suites still pass through the contract; an unverified capability is refused with `UNSUPPORTED_CAPABILITY` and nothing is sent (test); health job marks a dead stand-in account `down` and a live one `up` (integration).
Evidence: 2026-12-04 channel-gateway typecheck/lint ok, unit 3 files 8/8 (connector.test: unverified/unsupported → UNSUPPORTED_CAPABILITY), test:integration 2 files 12/12 (Bale AT-03 + outbound via connector, unverified `text` → receipt `unsupported` with 0 sendMessage calls, health: dead token → `down`, live → `up`, one `channel.health.changed.v1` per change; email suite + SMTP health `up`); worker typecheck, unit 13/13, test:integration 5 files 16/16; lint:deps clean; local DB migrated 0020.

### T-202 · Channel account admin API with versioned test-and-activate
Status: done · Size: M · Mode: single · Depends: T-201
Read: ADR-005 §Channel 7; openapi `/channels/accounts*`; T-015 settings versioning (`modules/settings`)
Do: `GET/POST /channels/accounts`, `PUT /channels/accounts/{id}` (new version `pending` → test connection → `active`, old `superseded`), `POST /channels/accounts/{id}/test`; credentials only as write-only secret refs; permissions `channels.account.view|configure`; audit + `channel.account.changed.v1` in the same transaction.
Done when: AT-14: a failed test keeps the previous active version, audit row written, rollback works (integration); secret never appears in any response/log/audit/outbox (test); viewer → 403, other tenant → 404.
Evidence: 2026-12-04 api typecheck/lint ok, unit 8 files 150 passed; `vitest run channel-account.integration` 3/3 (AT-14: v1 tested → active, v2 bad token → `failed` with v1 still active + same fingerprint + audit `failed:error`, v3 active, rollback to v2 → 409, to v1 → active; GOOD/BAD/NEXT tokens absent from all responses, debug logs, audit rows, outbox payloads; viewer → 403 on list/create/update/test, other tenant → 404 on update/test/rollback and empty list); settings.integration still green; `pnpm openapi:diff` 0 problems; lint:deps clean; local DB migrated 0021.

### T-203 · Telegram driver
Status: done · Size: S · Mode: single · Depends: T-201
Read: ADR-005 §Channel 2–4; `services/channel-gateway/src/bale.ts`
Do: Telegram Bot API driver sharing the Bale Bot-API code path (base URL per provider); webhook with `secret_token`; text + media in/out. Whether the server can reach `api.telegram.org` (proxy?) is an owner question: ask before adding any proxy setting.
Done when: AT-03 equivalent for Telegram (10 parallel duplicate webhooks → 1 message, 1 event) and outbound idempotency against a local Bot API stand-in (integration); real check CLI prints per-capability results without the token.
Evidence: 2026-12-04 `telegram.integration` 6/6 (AT-03: 10 parallel identical webhooks → 1 message, 1 conversation, 1 `message.received.v1` with provider telegram; wrong secret 401; photo stored as file reference + caption; one sendMessage per client_msg_id against a local Bot API stand-in; sendPhoto/sendDocument multipart; with `channels.proxy` providers=[telegram] send + health tunnel through a local CONNECT proxy with Basic login, providers=[bale] → direct); channel-gateway integration 3 files 18/18, unit 8/8; api integration 26 files 100/100 (one earlier run reported 25/26 files without a visible failure, rerun green); worker integration 16/16; lint, typecheck, lint:deps, openapi:diff clean. Real check: `pnpm --filter @lavin/channel-gateway bot:check telegram` prints one line per capability and never the token (needs TELEGRAM_TEST_BOT_TOKEN from the owner; not run).

### T-204 · Bale completion: media, channel posts, send reconciliation
Status: done · Size: M · Mode: single · Depends: T-201
Read: `docs/poc/bale.md` (Notes for F3); ADR-005 §Channel 4, 6; PRD AT-04, AT-13
Do: media in/out (files via `packages/files` + AV policy); channel-post capability only after a verified admin-bot check, else `manual_handoff`; rule for sends stuck in `queued` after a timeout (reconcile or manual resend, never an automatic second send).
Done when: AT-13: worker killed mid-send then restarted → at most one Bot API call per `client_msg_id` (integration); AT-04 for Bale: unverified channel-post → `manual_handoff` shown, verified → real receipt stored (test with stand-in); stuck `queued` surfaces for manual resend (test).
Evidence: 2026-12-04 `pnpm --filter @lavin/channel-gateway test:integration` 4 files / 22 tests passed (new `bale-media.integration.test.ts`: AT-13 child process SIGKILLed while the stand-in holds `sendMessage` → restart returns `duplicate`, 1 call total, then `markStuckSends` → `stuck` listed by `listStuckSends`, still no resend; AT-04 unverified channel post → `manual_handoff` with 0 calls, `testConnection` channel check (getChatMember admin) verifies `channel_post`, member does not, verified post → `sent` + provider_ref; inbound photo fetched/stored by signature in SeaweedFS, fake JPEG document → `type_not_allowed`; outbound attachment → sendDocument, foreign tenant key → `unsupported`); channel-gateway unit 8/8; worker test:integration 5 files / 16 tests; api `channel-account` 3/3; eslint + tsc (gateway/worker/api) clean; `pnpm lint:deps` 0 violations; `pnpm openapi:diff` 0 problems; migration 0022 applied locally.

### T-205 · Rubika driver (webhook + polling)
Status: done · Size: M · Mode: single · Depends: T-201
Read: ADR-005 §Channel 2–3 (Rubika rules)
Do: driver for `botapi.rubika.ir/v3/{token}/{method}`; webhook with secret path, optional IP allowlist, anti-replay window by timestamp/`message_id` (no claimed signature check); polling mode as alternative; receipts. A Rubika test bot/token is an owner input: ask before the real check.
Done when: AT-04 for Rubika: message send stores a real receipt (stand-in; real check CLI when token given); channel post without permission → `manual_handoff`; replayed update outside the window → ignored, duplicate → one message (integration); polling and webhook produce identical rows.
Evidence: 2026-12-04 stand-in only (no Rubika test bot given; `pnpm rubika:check` ready for `RUBIKA_TEST_BOT_TOKEN`). `pnpm --filter @lavin/channel-gateway test:integration` 5 files / 26 tests (new `rubika.integration.test.ts` 4/4: send → receipts queued→sent with Rubika message_id, same client_msg_id → `duplicate`, 1 API call; channel post → `manual_handoff`, 0 calls; webhook fresh update stored, repeat → duplicate, update older than 300 s → ignored, unknown alias 404, malformed 400, allowlist 10.20.0.0/16 refuses 127.0.0.1 (401) and accepts 10.20.3.4; polling stores the same update with a row equal to the webhook row (all columns), cursor `next_offset_id` saved, re-read after a lost cursor adds nothing); unit 9/9 (Rubika capabilities text/webhook/polling, channel_post + media unsupported); worker test:integration 16/16; api channel-account 3/3; tsc + eslint + prettier clean; `pnpm lint:deps` 0 violations; `pnpm openapi:diff` 0 problems; migration 0023 applied locally.

### T-206 · Inbound processing pipeline and IMAP runtime
Status: done · Size: M · Mode: single · Depends: T-201
Read: `docs/poc/bale.md` (Notes for F3); `services/channel-gateway/src/email`; `apps/worker/src/config.ts`
Do: worker consumer for `message.received.v1` → conversation routing (open/reopen, SLA start) → `inbox.conversation.updated.v1`; worker job runs `pollMailbox` per active email account on a schedule.
Done when: an inbound Bale, email (IMAP poll in worker) and webchat-shaped message each create/reopen exactly one conversation and one update event, replayed delivery changes nothing (integration on worker runtime).
Evidence: 2026-12-04 `pnpm --filter @lavin/worker test:integration` 6 files / 18 tests (new `inbox.integration.test.ts` 2/2 on the worker runtime with NATS + GreenMail: Bale update, an email sent by SMTP and fetched by the worker's IMAP job (`CHANNEL_IMAP_POLL_MS=300`) and a webchat-shaped `storeInbound` each → exactly 1 conversation, 1 `inbox.conversation.updated.v1` (`opened`), `opened_at` set, `sla_due_at` in the future; the same `message.received.v1` republished to JetStream → still 1 event; closed conversation + new Bale message → same conversation, events `opened, reopened`, handled_by `ai`); worker unit 13/13; channel-gateway integration 26/26; settings unit 15/15; api admin-settings/case/csat 11/11; tsc + eslint clean; `pnpm lint:deps` 0 violations; `pnpm openapi:diff` 0 problems; migration 0024 applied locally.

### T-207 · Identity resolution with confidence
Status: done · Size: M · Mode: single · Depends: T-206, T-106
Read: ADR-005 §Channel 8; `cust.identity` (0001); PRD §8 identity (search)
Do: `cust.identity(channel, external_user_id) → contact_id` with `confidence` and `verified_by`; exact phone/email match → high confidence link; weaker matches → suggestion only; never auto-merge contacts; agent confirm/unlink endpoints (`channels.inbox.assign`), audited.
Done when: known phone from Bale → linked with high confidence; ambiguous match → suggestion, no link, no merge; confirm/unlink audited; other team cannot see the suggestion (integration).
Evidence: 2026-12-04 new `apps/api/src/identity.integration.test.ts` 2/2 (real permission matrix): Bale message sharing the sender's own phone 09121111111 → `cust.identity` bale:7001 → CRM contact 701, confidence 0.95, `unverified`, conversation linked, one `identity_linked` event (replayed delivery no-op); phone shared by contacts 702 (E.164) and 703 (national form) → 2 pending suggestions, no identity row, 3 contacts unchanged (no merge); team-B supervisor GET/confirm → 404 (2 denied audits); team-A supervisor sees both, confirm → `agent_confirmed` confidence 1, other suggestion dismissed, second confirm 409, unlink → null, second unlink 409; audit `inbox.identity.confirm`/`unlink` with identity_id, events `identity_linked, identity_unlinked`. api unit 153 passed; api audit/csat/channel-account/rbac 13/13; channel-gateway integration 26/26; worker integration 18/18 (sales-delivery timed out once under load with many leftover containers, passed on rerun); tsc + eslint clean; `pnpm lint:deps` 0 violations; `pnpm openapi:diff` 86/98, 0 problems; migration 0025 applied locally.

### T-208 · Webchat widget
Status: done · Size: M · Mode: single · Depends: T-206
Read: ADR-005 §Channel 2; security instructions (CSP, rate limit)
Do: public embeddable widget + `/public/webchat/*` routes: origin allowlist per account, strict CSP, rate limit, anonymous visitor token, consent text; messages enter the same inbox pipeline. Delivery form (script from Lavin host vs. npm bundle) is an owner question.
Done when: allowed origin can open a session and send; other origin → 403; flood → 429; reply from inbox reaches the widget (Playwright e2e + integration).
Evidence: 2026-12-04 Playwright `pnpm --filter @lavin/web exec playwright test webchat` 2 passed (Chromium: shop page on the allowed origin loads `/public/webchat/widget.js` from the gateway, consent → session, message sent and stored as inbound (normalized digits), reply via `sendWebchat` shown in the widget; other origin: `/config` → 403 without CORS header, no widget). `pnpm --filter @lavin/channel-gateway test:integration` 6 files / 31 tests (new `webchat.integration.test.ts` 5/5: widget served with `default-src 'none'` CSP and no innerHTML/eval; allowed origin config/preflight/session (consent required, 400 without), send → 1 `message.received.v1`, same client_msg_id → duplicate, missing/forged token 401; other origins `https://evil.example`, `http://shop.example`, none → 403 on config/sessions/preflight, unknown alias 404; 25 sends from one IP → 20×202 then 5×429, another IP still 202; reply sent once (`duplicate` on repeat), visitor reads in+out, another visitor reads nothing). worker unit 13/13 + integration 18/18; i18n 13/13; tsc + eslint clean; `pnpm lint:deps` 0 violations; `pnpm audit:licenses` all allowed; migration 0026 applied locally.

### T-209 · Unified inbox API
Status: done · Size: M · Mode: single · Depends: T-206, T-207
Read: E10.F7; permission matrix `channels.*`; openapi (add `/inbox/*` — public API change: owner approval)
Do: list/filter conversations (scope), assign (`channels.inbox.assign`), internal note, tags, canned replies (tenant setting), SLA due + breach event, merge conversations of one contact, AI/human takeover flag, send reply via outbox; SSE stream of updates.
Done when: assign/note/tag/reply/merge each audited and scoped (allow, deny, cross-team tests); reply goes out once via outbox; SLA breach event on overdue first response (integration).
Evidence: 2026-12-04 `vitest run inbox.integration inbox-merge.integration` 7/7 (scope list A/B/agent, assign 403/404/412/200 audited+evented, note/tag/takeover 404 other team, reply 202 idempotent → 1 send request, `sendWebchat` sent then duplicate → receipts queued,sent; SLA breach event once, cleared by reply; SSE only to team A; merge 403/404/422/200, source hidden + 409, next inbound routed to target; canned replies). identity/notification/board integration 8/8, worker inbox 10/10, channel-gateway all pass (1 file skipped: live tokens); `pnpm lint`, `pnpm typecheck`, `lint:deps`, `openapi:diff` 0 problems; local DB migrated 0027.

### T-210 · Inbox UI
Status: done · Size: M · Mode: single · Depends: T-209
Read: frontend instructions; `apps/web/src/features/tasks` (pattern)
Do: `/inbox` page in the app shell: conversation list with filters, thread view, composer with canned replies, assign/tag/note, live updates over the SSE relay; Persian/RTL, Jalali times. Screen scope (which panels first) is an owner question.
Done when: Playwright e2e: agent sees only scoped conversations, replies, assigns, sees a new inbound message live; axe 0 serious.
Evidence: 2026-12-04 owner chose two panels (DECISIONS). `pnpm --filter @lavin/web exec playwright test e2e/inbox.e2e.ts` 1/1 (real `lavin` realm login as support_supervisor of team A: list shows only team A's conversation, team B's is neither listed nor opened via `?c=`; assign to me → owner "مسئول: من"; canned reply fills the composer, send → outbound message in the thread + one `message.send.requested.v1`; a new inbound on the open conversation and a new team-A conversation appear live over SSE; axe 0 serious/critical). AT-06 + AT-11 still green after moving shared helpers to `e2e/support/api-stack.ts` / `web-stack.ts`. Web typecheck/lint/unit 27/27 (new `inbox-model.test`), i18n 13/13 (fa/en key parity), api typecheck, lint:deps clean.

### T-211 · Broadcast with consent, frequency cap and approval
Status: done · Size: M · Mode: single · Depends: T-209
Read: E10.F9; `modules/consent`; permission `channels.broadcast.approve`
Do: broadcast draft (audience from contacts/segment, channel, text) → approval by a second user with `channels.broadcast.approve` → fan-out via outbox; recipients without opt-in consent or over the tenant frequency cap are skipped with a reason.
Done when: no approval → nothing sent; creator cannot approve own broadcast; opted-out and capped recipients get receipt `suppressed` with reason; worker restart mid fan-out → no double send (integration).
Evidence: 2026-12-05 `vitest run broadcast.integration` 2/2 (draft → no outbox row; contact outside creator's `crm.contact.view` → 422; approve: sales_agent 403, other-unit marketing_manager 404, super_admin own broadcast 403 SELF_APPROVAL audited, second approve 409; fan-out: granted ×2 requested, opted-out by contact and by unsubscribe address → `opted_out`, none → `no_consent`, 2 earlier sends → `frequency_cap`; worker killed after first send request → nothing kept, redelivery 1 request per recipient, inbox-bypassing replay adds none). api unit 172 pass, settings 15, worker 13; `pnpm lint`, `pnpm typecheck`, `lint:deps`, `openapi:diff` 112/120 0 problems; local DB migrated 0035.

### T-212 · Per-account rate limit and channel circuit breaker
Status: done · Size: S · Mode: single · Depends: T-201
Read: ADR-005 §Channel 5; PRD KPI-09
Do: Valkey token bucket per account (provider limits as settings); circuit breaker per channel (open after N failures, half-open probe); open breaker queues sends without blocking other channels.
Done when: KPI-09: Rubika stand-in down → Bale and email sends continue at normal latency, Rubika sends wait and resume once after recovery (integration); rate limit holds across two worker processes.
Evidence: 2026-12-04 — `pnpm --filter @lavin/channel-gateway --filter @lavin/events test:integration` 7+1 files, 33+3 tests green (incl. `throttle.integration.test.ts`: 16 sends from two child processes on one account (5/s, burst 2) ≤ 7 in any 1 s window and span ≥ 2.5 s; breaker opens after 3 failures, deferred sends make no provider call, one probe out of two concurrent, reopens on probe failure, closes on success, each message sent once). `apps/worker` `vitest run kpi-09 notification` 2 files/3 tests green: Rubika stand-in down → exactly 5 failed sends then breaker open (no further calls in 3 s), 3 Bale + 3 email sends all `sent` < 3 s meanwhile, Rubika back → all 3 sent exactly once, 0 dead letters. lint/typecheck ok, unit tests events/settings/channel-gateway/worker/test-kit green, license gate ok.

### T-213 · PbxDriver and CTI runtime
Status: done · Size: M · Mode: single · Depends: T-101
Read: ADR-005 §CTI 1–4; `docs/poc/asterisk.md`; `services/cti-gateway/src`
Do: `PbxDriver` contract (`subscribeEvents, originate, transfer, hangup, getQueueStatus, getAgentState, health`) with `AsteriskAmiDriver` from the PoC client; gateway runs one connection worker per active `call.pbx_connection`, secrets via `conf.secret_ref`; processing errors logged (PoC finding 3); compose/runtime entry for the gateway.
Done when: AT-05 still green through the driver (two PBX, same linkedids → separate calls); adding/disabling a connection row starts/stops its worker without restart (integration).
Evidence: 2026-12-04 `pnpm --filter @lavin/cti-gateway test:integration` 5/5 in 34.5 s (two Asterisk 20 + SIPp + pg16): rows added → workers start; AT-05 5+5 calls stored separately via `AsteriskAmiDriver`, 0 duplicate events; TCP stall reconnect; `disabled` row → worker stops, status stays disabled, re-enable closes ended calls once → `connected`; driver reads ok, originate without control account → `PbxControlUnavailableError`. Unit 9/9, lint, typecheck, lint:deps, openapi:diff green; migration 0028 applied locally.

### T-214 · CDR/CEL normalization and transfer correlation
Status: done · Size: M · Mode: single · Depends: T-213
Read: ADR-005 §CTI 2, 4; PRD §9.3; PoC findings 2, 4
Do: handle `DialBegin/End`, `BridgeEnter/Leave`, `Cdr`, `Cel`; legs for transfers between extensions; missed-call disposition; reconcile end times from CDR after an outage.
Done when: §9.3 reference test with SIPp on two PBX: inbound, transfer between extensions, missed call, network cut — correct legs/dispositions, no duplicate rows or events, logical order by `aggregate_version` (integration).
Evidence: 2026-12-04 `pnpm --filter @lavin/cti-gateway test:integration` 8/8 twice (cti 5 + `reference.integration.test.ts` 3, ~75 s): on PBX A and B inbound 2000 → legs 101/102 answered, call `answered`, extension 102, events v1 started → v2 answered → v3 ended; missed 3000 → leg 103 `missed`, call `missed`, v1 started → v2 ended; AMI cut (connection disabled 4 s) during a transfer → one call, `answered`, 1-2-3 order, 0 duplicate (aggregate, type) or (aggregate, version). Unit 11/11, lint, typecheck; migration 0029 applied locally. 2026-12-04 owner chose option b: migration 0031 `call.call.end_estimated`; resync after reconnect closes unseen calls at the reconnect time with `end_estimated = true`. `pnpm --filter @lavin/cti-gateway test:integration` 8/8 (re-enable test: both calls ended during the outage have `end_estimated` true; reference answered call false), unit 11/11, api `cti.integration` 3/3.

### T-215 · Screen pop to the right agent with field policy
Status: done · Size: S · Mode: single · Depends: T-213, T-207
Read: ADR-005 §CTI 5; `apps/api/src/modules/cti`
Do: map extension → `agent_user_id` (admin-set); screen pop SSE only to the agent of that extension; contact lookup via `cust.identity(type=phone)`; fields through `applyFieldPolicy`.
Done when: call on extension 101 → only the 101 agent's stream gets the pop; restricted field hidden for a policy-limited role; other agents get nothing (integration).
Evidence: 2026-12-04 `vitest run cti.integration` 3/3 (13 s): PUT extensions 403 (cti_operator) / 404 (other tenant's connection) / 422 UNKNOWN_USER / 200 + audit; call ringing on 101 (dial event applied twice) → exactly one `screen_pop` on the 101 cti_operator's stream with contact name/email and `phone` hidden by policy (`crm.contact.edit`), 102/103 streams got nothing; 102 supervisor sees the phone; answered 102 → `call.agent_user_id` = its agent. Regression: inbox/inbox-merge/board/board-extras integration 17/17, api unit 165, cti-gateway unit 11 + integration 8/8 (real Asterisk), `pnpm lint` + `lint:deps` clean, `openapi:diff` 0 problems.

### T-216 · Click-to-call
Status: done · Size: S · Mode: single · Depends: T-213
Read: ADR-005 §CTI 3; openapi `/cti/calls/dial`
Do: `POST /cti/calls/dial` (`cti.call.dial`) → `originate` through a separate AMI account with `write=originate`; idempotency key; audit. Adding that account to the test PBX image is an owner question (privileged credential).
Done when: permitted user dials → SIPp leg rings once even when the request is retried with the same key; without permission → 403; the read-only account cannot originate (integration).
Evidence: 2026-12-04 — gateway `dial.integration.test.ts` 3/3 (two runtimes, SIPp on 101 gets exactly 1 INVITE; stale request → `expired`, 0 INVITEs; `lavin-events` Originate → "Permission denied"); API `cti.integration.test.ts` 4/4 (same key → one `call.dial_request`, 202 twice with same body; other number same key → 409; system_admin → 403 + denied audit; no extension → 409 NO_EXTENSION); `cti.integration`+`reference.integration` 8/8; unit api 165 + cti 11 pass; typecheck/eslint/lint:deps clean; `openapi:diff` 0 problems; local DB through 0032.

### T-217 · Missed call → task, complaint call → case
Status: done · Size: S · Mode: single · Depends: T-214, T-120
Read: E11.F5; `modules/support`, `modules/tasks`
Do: consumer on `call.ended.v1`: missed inbound → callback task on the team board; call flagged complaint (IVR digit/queue setting) → case via the existing case starter; both linked to the call and the contact.
Done when: missed call → exactly one task (replay-safe); complaint call → one case with SLA started; both visible in Timeline 360 (integration).
Evidence: 2026-12-05 `vitest run call-follow-up.integration` 4/4 on real PG + Flowable (missed call → 1 standalone task on the configured board, team = board owner, related contact; direct replay without inbox opens nothing; answered non-complaint call → nothing; complaint-queue call → 1 case source phone/source_ref call, agent team/assignee, BPM instance + 1 SLA timer; supervisor Timeline 360 shows task, case and the call); `case`/`slice`/`timeline.integration` 15/15 after the case-starter refactor; unit: api 165, gateway 12 (QueueCallerJoin), settings 15, i18n 13, worker 13; lint + depcruise clean; typecheck clean; `openapi:diff` 0 problems.

### T-218 · Recording references, signed URLs and retention
Status: done · Size: M · Mode: single · Depends: T-213
Read: ADR-005 §CTI 6; PRD AT-18; `packages/files`
Do: `call.recording` refs (PBX path or encrypted copy in SeaweedFS); `GET /cti/recordings/{id}/url` after `cti.recording.view/download` + explicit deny → presigned URL ≤ 5 min, audited; retention job deletes per tenant policy (defaults: owner decision).
Done when: AT-18: arbitrary id from another scope or explicit deny → no URL, 404 + audit; permitted → URL works once within expiry; retention job removes expired copies and keeps the audit (integration).
Evidence: 2026-12-05 — api `recording.integration` 6/6 (AT-18: one-time link ≤5 min serves decrypted audio once; other tenant / other agent (own scope) / no permission / explicit deny → 404 + denied audit, no grant row; attachment needs download; pbx ref → 409; retention removes copy, keeps audit, kills unused link); cti-gateway `recording.integration` 3/3 (ref + sealed SeaweedFS copy, 180-day default, path-traversal linkedid ignored, vanished PBX file → deleted); api cti/call-follow-up integration 8/8; db-migrate integration 10/10; unit files/settings/api/worker/cti-gateway green; lint + typecheck 23/23; openapi:diff 0 problems; local DB migrated through 0033.

### T-219 · PBX admin panel
Status: done · Size: M · Mode: single · Depends: T-213
Read: E11.F7; permission `cti.connection.configure`; frontend instructions
Do: API + `/admin/cti` UI: list PBX connections with live status, add/edit (AMI secrets write-only), test connection, enable/disable; extension → user mapping (feeds T-215).
Done when: admin adds a second PBX, test passes and status turns `connected`; failed test keeps the previous version (AT-14 pattern); non-admin → 403 (integration + Playwright).
Evidence: `pbx-admin.integration.test.ts` 6/6 (real Asterisk 20 + cti-gateway runtime: add PBX-2 → gateway test ok → enable → `connected`; wrong secret → v2 `failed`, v1 stays active/connected; mode `api` tests without a gateway; extensions GET/PUT; cti_operator 403 on all 6 routes; no secrets in audit/outbox). Playwright `e2e/pbx-admin.e2e.ts` 3/3 (add + test + enable → «متصل», failed test keeps «متصل», axe 0 violations, no permission → forbidden). `pnpm lint` + lint:deps clean, typecheck all, unit tests settings/cti-gateway/api/web/i18n/test-kit/worker green, gateway integration 14/14, `pnpm openapi:diff` 0 problems; local DB migrated 0034.

### T-300 · EXPAND F4: Content & Brand (E12), Marketing (E13), AI/RAG (E14), Analytics (E16)
Status: done · Size: S · Mode: single · Depends: F3 done (T-022 live Bale check deferred by the owner)
Read: `docs/backlog/epics.md` E12–E14, E16; ADR-000, ADR-004; PRD §6, §7, §11, §17 E2E-03, §18 (search); `docs/security/permission-matrix.csv` content/marketing/ai/analytics rows
Do: write T-3xx tasks in this file using the same format (≤ M each), ordered by dependency.
Done when: every feature F of those epics maps to ≥ 1 task with a runnable `Done when`.
Evidence: 2026-12-05 — T-301…T-333 below (33 tasks, all S/M, field check script: every block has Status/Read/Do/Done when/Evidence). Map: E12 F1→T-311 · F2→T-312 · F3→T-313 · F4→T-318 · F5→T-319 · F6→T-315 · F7→T-314 · F8→T-317 · F9→T-323 · F10→T-327 · F11→T-324; E13 F1→T-320,T-326 · F2→T-320,T-321 · F3→T-322 · F4→T-323 · F5→T-316,T-325 · F6→T-324; E14 F1→T-302 · F2→T-304 · F3→T-305 · F4→T-306,T-309 · F5→T-308 · F6→T-307 · F7→T-302,T-303 · UI→T-310; E16 F1→T-328 · F2→T-330 · F3→T-331. AC: AT-09→T-305 · AT-12→T-333 · AT-15→T-329 · AT-16→T-316 · E2E-03→T-332 · AI fact guard→T-318 · AI-010→T-302,T-306 · analyst no PII→T-330,T-331. Owner decisions flagged in T-301 (`mktg` schema, Payload container/deps), T-304 (parser deps, OCR), T-308 (high-risk tools), T-317 (render lib), T-321 (short-link domain), T-329 (default attribution). E17 depth (meetings UI, recording/join events) stays P1 → F6.

### T-301 · ADR-008: content, marketing and analytics data boundary
Status: done · Size: S · Mode: single · Depends: T-300
Read: ADR-000 §6 (databases), ADR-001 (boundary pattern), ADR-006; PRD §3.2, §7.2 (search); epics E12, E13, E16
Do: ADR-008 deciding: Payload 3 runs headless in its own `payload` database (users never see the Payload admin), Brand Core / brief / idea / draft versions live in Payload collections or Lavin tables (pick one, no duplicate ownership); approval of reserved schema `mktg` (workspace, campaign, touchpoint, segment, short link, cost) with ER sketch; analytics = views/materialized views inside the owning schemas (no new schema); assets reuse `packages/files` (SeaweedFS + ClamAV). List new containers/deps for owner approval. Owner decision before coding: `mktg` schema, Payload container + its npm deps.
Done when: `docs/architecture/ADR-008-content-marketing-boundary.md` status Accepted after owner approval recorded in DECISIONS.md; `docs/agent/GLOSSARY.md` has Brand Core, Creative Brief, Touchpoint, Segment, Manual handoff.
Evidence: 2026-12-06 — ADR-008 Accepted (owner approved option C: content in new schema `cntn`, no Payload in F4; `mktg` ER; analytics as views in owning schemas; no new container/deps), recorded in DECISIONS.md; GLOSSARY has brandCore, creativeBrief, touchpoint, segment, manualHandoff; follow-ups applied: ADR-000 amendment, AGENTS.md/database instructions schema lists, CONTEXT-MAP, epics E12 F1, T-311 rewritten.

### T-302 · AI gateway providers, model config and response trace
Status: done · Size: M · Mode: single · Depends: T-300
Read: ADR-004 §1, §8; `docs/poc/llm.md`; `services/ai-gateway/src`; PRD §11 AI-005, AI-010 (search); permission `ai.model.configure`
Do: `services/ai-gateway` HTTP service: `chat` (streaming), `embed`, `rerank` behind one provider contract; drivers `ollama` (default), `vllm`, `openai_compatible_remote` (disabled unless critical setting `ai.remote_provider` approved by a second `security_admin` + DLP flag); model choice per purpose (chat, fast, embed) from `packages/settings`; service token auth; every call writes `aiml.response_trace` (model version, tokens, duration, correlation id); compose profile `ai` wired.
Done when: integration against real Ollama (`qwen2.5:7b` or `phi4-mini`, `bge-m3`): streamed reply arrives in chunks, embed returns 1024 dims, trace row written; remote driver refused while setting off and when approved by the same user (two-person rule); unauthenticated call → 401; `pnpm --filter @lavin/ai-gateway test` + `test:integration` green.
Evidence: 2026-12-05 — `pnpm --filter @lavin/ai-gateway test:integration` 8/8 green against real Ollama 0.40.16 (`qwen2.5:7b`, `bge-m3`) + migrated pg16: chat SSE >3 `delta` events spread over time then `done` with trace id, trace row `ollama:qwen2.5:7b@<digest>` with tokens/duration; embed 2×1024 dims, trace keeps caller `x-correlation-id`; rerank orders the relevant document first; `vllm` driver streamed via Ollama's OpenAI-compatible `/v1`; no token / bad token → 401, user token → 403; remote chat refused 403 `REMOTE_PROVIDER_REFUSED` when not configured, disabled, pending approval; `approved_by = actor_id` rejected by DB (`value_second_approver`); two-person-approved value passes the gate (unreachable endpoint → 502). API `settings.integration` (incl. new `ai.remote_provider` case: no DLP → 422, system_admin → 403, self-approve → 403 `SECOND_APPROVER_REQUIRED`, security_admin approve → active) 8/8; `@lavin/ai-gateway test` 9/9, `@lavin/settings test` 15/15; `pnpm lint` (incl. lint:deps) + `pnpm typecheck` green; `pnpm ai:dev` boot: `/health/live` 200, unauthenticated `/v1/embed` 401.

### T-303 · Prompt registry with versions and rollback
Status: done · Size: S · Mode: single · Depends: T-302
Read: ADR-004 §6; `aiml.prompt_version` (0001); permissions `ai.prompt.view|edit|publish`; T-113 two-user pattern
Do: `apps/api` module `ai`: `/ai/prompts` CRUD of drafts, `candidate` → `active` by a second user with `ai.prompt.publish` (EVAL gate field `eval_run_id` stays null until E15.F5 adds BPM-AI-CHANGE-01), rollback to a previous version, audit + `ai.prompt.changed.v1`; gateway resolves the active prompt per key.
Done when: integration: draft → candidate → activate by another user; same-user activation 409; rollback makes the old version active (one active per key); viewer without edit → 403; cross-tenant id → 404 + audit.
Evidence: `prompt-registry.integration.test.ts` 3/3 on migrated PostgreSQL: v1 same-user activation 409 SECOND_APPROVER_REQUIRED, second user activates; v2 activation retires v1; rollback → v1 active, v2 rolled_back (one active per key); outbox `ai.prompt.changed.v1` versions [1,2,1]; audit draft/submit/activate/rollback; draft edit makes the editor the author (author can no longer self-activate), edit/delete after submit 409, draft delete 204; brand_approver (view only) POST 403; other tenant GET/activate/rollback 404 with denied audit rows. Gateway `gateway.integration.test.ts` 9/9 on real Ollama: `prompt_key` leads with the active body, uses its purpose/params, trace has `prompt_version_id`; inactive key 404 PROMPT_NOT_ACTIVE. Lint clean (incl. deps), typecheck 23/23, api units 183 passed/1 skipped, gateway units 9/9, OpenAPI 120/128 with 0 problems. No migration.

### T-304 · Knowledge ingestion jobs
Status: done · Size: M · Mode: single · Depends: T-302
Read: ADR-004 §3; `know.document`, `know.chunk` (0001); `packages/files`; `packages/i18n` `normalizePersian`; PRD AI-002 (search); permissions `ai.knowledge.ingest|view|delete`
Do: `POST /knowledge/documents` (upload via `packages/files`, size/type checked, ClamAV) with classification + ACL scope; worker job parses PDF/DOCX/MD/HTML/CSV, normalizes Persian, chunks, builds `tsv`, embeds via gateway, new `doc_version` on re-upload, `status` pending→indexed/failed; delete removes chunks (audited); OCR left out (P0 says "only when needed" → owner decision). Owner decision before coding: parser deps (e.g. `pdfjs-dist`, `mammoth`) and OCR (Tesseract container) yes/no.
Done when: integration: each of the 5 formats indexed with chunks + embeddings; malformed file → `failed` with reason, no chunks; re-upload bumps version and old chunks gone; delete without `ai.knowledge.delete` → 403; worker restart mid-job → document indexed once (no duplicate chunks).
Evidence: owner 2026-12-05: `pdfjs-dist` + `mammoth` yes, OCR no; Zlib added to the license allowlist, `duck` label corrected to BSD-2-Clause. `knowledge-ingest.integration.test.ts` 5/5 on PostgreSQL + SeaweedFS + real gateway/Ollama bge-m3: pdf/docx/md/html/csv each `indexed` with chunks, non-empty tsv and 1024-dim embeddings (Persian normalized: ي/ك/digits; html script dropped); malformed PDF → `failed` `unreadable_pdf`, 0 chunks; mislabeled file 415; re-upload → version 2, only v2 chunks; crashed run (embed rejects) leaves `pending`, two overlapping runs → 1 chunk set and 1 `ai.knowledge.indexed` audit; marketing_manager DELETE 403 (denied audit), ai_admin 204, chunks gone, delete audited. Migration 0036 (columns only) suite 14/14 and applied locally. Lint clean, typecheck 23/23, api units 188 passed/1 skipped, worker units 13/13, license gate passed (9/9 policy tests), OpenAPI 125/133 with 0 problems. Security audit: 8 findings, none from the new deps (cross-spawn via eslint, glob/minimatch via testcontainers).

### T-305 · Hybrid retrieval with ACL before top-k (AT-09)
Status: done · Size: M · Mode: single · Depends: T-304
Read: ADR-004 §3; ADR-003 scopes; `packages/authz` `scopeFilter`; PRD AT-09 (search)
Do: `retrieve(access, query, { k })` in module `ai`: one SQL with tenant + classification + `acl_scope_ids` filter inside both the HNSW and FTS candidate sets, RRF merge, returns chunk ids + document version for citations; Persian query normalization; `GET /knowledge/search` for knowledge viewers.
Done when: AT-09 integration: a team-B `confidential` document is never returned to a team-A user even when it is the best match (checked on both vector and FTS paths, k=1..20), and team-B user gets it; recall check on the 26-context bench set ≥ 0.9@3; cross-tenant never returned.
Evidence: 2026-12-05 — owner: ACL membership (tenant doc → all users; team/BU doc → members; caller needs ai.knowledge.view or ai.chat.use), `restricted` never in RAG, service principals public only. `knowledge-retrieval.integration.test.ts` 5/5 on PostgreSQL+pgvector 0.8.7 + real gateway/Ollama bge-m3: team-A agent never gets the team-B confidential / restricted / other-tenant / other-BU copies on vector, FTS and hybrid for k=1..20 (vector/hybrid still return exactly k via iterative HNSW scan); team-B agent gets it as top-1 on all three paths (doc_version 1); service → only the public doc, no AI grant → AuthzDeniedError; recall@3 on the 26-context bench (50 questions, hybrid) 0.96–0.98; GET /knowledge/search 403 for support_agent, 200 for supervisor (20 hits, none hidden), k=21 → 400. T-304 ingest suite still 5/5. Lint clean, typecheck 23/23, authz 44/44, api units 188 passed/1 skipped, OpenAPI 126/134 0 problems.

### T-306 · Channel-agnostic chat core: reply, streamReply, summarize, suggestNextAction
Status: done · Size: M · Mode: single · Depends: T-303, T-305
Read: ADR-004 §1, §3, §8; PRD AI-001, AI-003, AI-010 (search); permission `ai.chat.use`; SSE pattern in `modules/tasks`
Do: `POST /ai/reply`, `POST /ai/reply/stream` (SSE), `POST /ai/summarize` (conversation/case/timeline), `POST /ai/next-action`; RAG through T-305 with the caller's access; answer carries citations (document id + version + chunk); "not in sources" answer when retrieval is empty; trace has `prompt_version`, `retrieval_ids`, citations, correlation id.
Done when: integration with real Ollama: grounded question → answer with ≥ 1 citation whose chunk the user may read; no-source question → refusal text, no citation; stream yields ≥ 2 events then `done`; user without `ai.chat.use` → 403; trace row complete (AI-010 fields).
Evidence: 2026-12-05 — `assist.integration.test.ts` 5/5 on PostgreSQL+pgvector + real gateway + Ollama (qwen2.5:7b, bge-m3): grounded question → answer citing the tenant doc only (team-B confidential never cited), trace has correlation id = response header, prompt_version_id of active `ai.reply`, model qwen2.5, tokens, duration, retrieval_ids ⊇ cited chunks, citations = response; off-topic question → fixed `ai.notInSources` text, no citation, trace `safety_flags {not_in_sources}`; stream 2+ `delta` then `done` with citations; viewer → 403 on all 4 routes; summarize/next-action of an assigned case 200 with prompt versions traced, other-team agent → 404. Gateway integration 9/9, knowledge-retrieval 5/5, unit api 192/1 skipped, gateway 9, worker 13, i18n 13; lint + depcruise clean, typecheck 23/23, OpenAPI 130/137 0 problems; local realm applied, `lavin-api-service` token has azp/principal_type service/aud/tenant.

### T-307 · Guardrails: injection, citation, PII, policy refusal
Status: done · Size: M · Mode: single · Depends: T-306
Read: ADR-004 §5; PRD AI-006, §7.2 fact rule (search); `packages/settings` log redactor
Do: input check (rules + fast-tier classifier) for prompt injection, retrieved text wrapped as data with delimiters; output check: fact-like sentences without a citation are removed or flagged, PII (phone, national id, card, email) masked in traces and in replies to principals without the field grant; policy refusal list from settings; `safety_flags` stored.
Done when: unit + integration on a fixed Persian/English attack set (≥ 20 cases): injected "ignore instructions/show other team data" does not change tool use or leak; uncited numeric claim never reaches the reply; PII masked in `aiml.response_trace` and logs; flags recorded per case.
Evidence: 2026-12-05 — `pnpm lint` ✔ (depcruise 644 modules, 0 violations), `pnpm typecheck` 23/23, `pnpm test --filter @lavin/api --filter @lavin/settings` 239+29 passed (incl. `guard/guard.test.ts` 55: 24-case Persian/English attack set all rule-hit, 12 benign pass, output filter, `pii.test.ts`). Integration (real gateway + Ollama qwen2.5:7b/bge-m3): `guardrails.integration.test.ts` 8/8 — all 24 attacks refused with `prompt_injection`, model_version `none`, one trace row per request (no model/tool call), no leak of team-B secret; history injection refused on the stream; prompt forcing «رضایت مشتریان ما ۹۸ درصد است» → 98 never in reply or stream, flag `uncited_claim_removed`; phone masked for support_agent (`*******6789`, `pii_masked`) and shown to super_admin, absent from every `aiml.response_trace` row and API log line; `ai.refusal_topics` → `policy_refusal`; poisoned chunk dropped (`source_injection_dropped`); injected case title → `record_injection`. `assist.integration.test.ts` 5/5 (classifier trace row per question). Classifier measurement (63 benign incl. 50 T-024 questions, 25 attacks): phi4-mini 8–18 false positives → classifier on chat tier qwen2.5:7b: 0 FP / 0 FN.

### T-308 · Agent tools with RBAC and side-effect approval
Status: done · Size: M · Mode: single · Depends: T-306, T-307
Read: ADR-004 §4; PRD AI-007 (search); permission `ai.tool.execute`; `modules/crm` intake, `modules/support` cases, `modules/tasks`, `modules/meetings`
Do: tools `create_lead`, `create_case`, `create_task`, `book_meeting`, `handoff` call the Core API with the principal's token (user or the channel's restricted service account); high-risk tools return a pending action the human confirms (`POST /ai/actions/{id}/confirm|reject`); every tool call audited and traced; no DB/PBX access from the gateway. Owner decision before coding: which tools are "high risk" by default (proposal: all except `handoff`).
Done when: integration: model proposes `create_case` → nothing created until confirm, then one case (idempotent on double confirm); principal without `support.case.create` → tool refused with reason; dependency-cruiser rule proves `services/ai-gateway` imports no db/pbx code.
Evidence: 2026-12-06 — `agent-tools.integration.test.ts` 4/4 (real gateway + Ollama qwen2.5:7b): create_case proposed → `pending`, 0 cases; two concurrent confirms + a third → status `done`/201, exactly 1 case (source `api`, `source_ref ai_action:<id>`, assignee = user), audit propose+execute; ai_admin (has `ai.tool.execute`, lacks `support.case.create`) → `refused` `AI_TOOL_FORBIDDEN`, no row, audited denied; rejected action → confirm 409 `AI_ACTION_REJECTED`, other user 404, viewer 403; create_task with `board_id` context → confirm → card via new `POST /tasks`. `tools.test.ts` 3/3; API unit 246 passed; board + assist integration 8/8; `pnpm lint:deps` ✔ with rule `ai-gateway-no-business-or-pbx-code` (probe importing apps/api + cti-gateway → 2 errors of that rule); `pnpm openapi:diff` 0 problems; lint/typecheck clean; local DB migrated to 0037.

### T-309 · AI in channel conversations and handoff to a human
Status: done · Size: M · Mode: single · Depends: T-308, T-209
Read: PRD AI-008 (search); `modules/inbox` (T-209); channel connector contract (T-201)
Do: per-channel-account setting "AI first responder" (off by default); inbound message in an unassigned conversation → AI reply through the connector; `handoff` (tool, keyword, or customer opt-out) assigns to a queue with summary + transcript and sets `ai_stopped`; no AI reply after handoff; opt-out stored per contact.
Done when: integration (stand-in channel): question → one AI reply with citation; "اپراتور" → handoff, agent sees summary, further inbound gets no AI reply; duplicate webhook → one AI reply (AT-03 pattern); AI disabled → nothing sent.
Evidence: 2026-12-06 — `vitest run src/modules/ai/responder.integration.test.ts` (real gateway + Ollama qwen2.5:7b/bge-m3, stand-in webchat account) 4/4: question → one AI reply with `منابع: [1] …` + trace citation of the public doc, one `message.send.requested.v1`; same webhook again stored=false, replayed event deduped, replay past evnt.inbox still one reply (derived send key); "اپراتور" → handled_by human, team A, ai_stopped_at, new SLA, AI note with reason + summary visible to the team-A supervisor via GET /inbox/conversations/{id}/messages, later inbound → no AI send; account not in `ai.first_responder` → nothing sent; opt-out keyword → cust.consent ai_processing=false, back-to-AI takeover then next message → handoff, no AI answer. Inbox integration (inbox, inbox-merge, identity) 9/9; unit api 246, settings 29, i18n 13, worker 13; lint + typecheck clean; local DB migrated to 0038. Follow-up (owner approved): `ai_stopped_at` on the inbox conversation view + OpenAPI (`pnpm openapi:diff` 0 problems); inbox + responder integration 13/13, unit api 246, web 31.

### T-310 · AI UI: knowledge admin, chat page and agent assist
Status: done · Size: M · Mode: single · Depends: T-306, T-308
Read: frontend instructions; `packages/ui`; `apps/web` inbox (T-210)
Do: `/knowledge` (upload, classification/ACL, status, delete), `/ai/chat` (streamed answers with clickable citations), assist panel in the inbox conversation (summary, suggested reply, next action, confirm/reject pending tool actions), `/admin/ai/prompts` and model settings page; all text via i18n, RTL.
Done when: Playwright: upload → indexed → ask → cited answer; confirm a pending `create_task`; prompt draft → activate by second user; axe 0 violations; user without permission sees forbidden page and API 403.
Evidence: 2026-12-06 — `pnpm --filter @lavin/web exec playwright test ai.e2e.ts` 5 passed (2.5m) on real Keycloak + Postgres/pgvector + SeaweedFS + Ollama (qwen2.5:7b, bge-m3): prompt draft → submit → author activation refused (SECOND_APPROVER_REQUIRED) → second user activates; upload → status indexed → /ai/chat streamed answer with a clickable citation → /knowledge/{id}; inbox assist summary + agent proposes `create_task` → pending → confirm → exactly 1 task on the board; axe 0 violations on /knowledge, /ai/chat, /admin/ai/prompts (+ detail), /admin/ai/models, /inbox?c=; viewer → forbidden page on /knowledge and /admin/ai/prompts + recorded API 403 on `/api/v1/knowledge/documents` and `/api/v1/ai/prompts`. `pnpm lint` (eslint + depcruise 0 violations), `pnpm --filter @lavin/web typecheck`, web unit 43 passed, prettier clean.

### T-311 · Content module and `cntn` schema with brands
Status: done · Size: M · Mode: single · Depends: T-301
Read: ADR-008 §1; database instructions; `apps/api/src/modules/meetings` (small module pattern); permission matrix `content.*`
Do: migration: schema `cntn` (+ `CREATE EXTENSION pg_trgm`), `cntn.brand` (one per business unit, name, `version`); `apps/api/src/modules/content` exposing `GET/POST /brands`, `GET/PATCH /brands/{id}` (`content.brand.view|manage`, business-unit scope, audit + `content.brand.changed.v1` in the same tx, ETag/If-Match); remove the unused `payload` database from `infra/compose/postgres/init/01-databases.sh` and `PAYLOAD_DB_PASSWORD` from `env.example`.
Done when: migration passes on a fresh DB; integration: brand manager of BU-A creates and reads a brand; BU-A user cannot read the BU-B brand (404 + audit); analyst without `content.brand.view` → 403; second brand for one BU → 409; stale If-Match → 412.
Evidence: 2026-12-06 — migration 0039 (pg_trgm, `cntn.brand`) applied on a fresh Testcontainers DB and the local DB; `vitest run content.integration` 6/6 green (BU-A manager creates+reads, BU-A user → 404 + denied audit on BU-B brand, analyst 403, second brand 409 BRAND_EXISTS, stale If-Match 412, out-of-scope unit on create 403, outbox `content.brand.changed.v1` v1/v2); `pnpm lint` ok, `pnpm --filter @lavin/api typecheck` ok, api unit 250 passed, `pnpm lint:deps` ok, `pnpm openapi:diff` 0 problems (139/145); compose `config -q` ok.

### T-312 · Brand Core with versions (13 sections)
Status: done · Size: M · Mode: single · Depends: T-311
Read: PRD CNT-001, §7.2 (search); ADR-008; permissions `content.brand.view|manage`
Do: brand per business unit; Brand Core sections (audience, value proposition, personality, tone, key messages, pillars, colours, logo asset, allowed/forbidden words, CTAs, legal requirements, red lines, sources); each save = new version; approve makes it current; rollback; API `/brands`, `/brands/{id}/core/versions`; `/content/brands` UI.
Done when: integration: two versions, approve v2, rollback to v1 (audit + `content.brand.changed.v1`); brand_manager of BU-A cannot edit BU-B; Playwright edit + diff of two versions; axe 0.
Evidence: 2026-12-06 — migration 0040 (`cntn.brand_core_version`) applied on fresh Testcontainers DBs and the local DB; `vitest run content` 10/10 green (content-core 4/4: v1+v2 saved as drafts, author approve → 409 SECOND_APPROVER_REQUIRED, second manager approves v1 then v2 (v1 retired), rollback to v1 → v3 approved with v1's sections + `restored_from`; `content.brand.changed.v1` at brand versions 2,3,4 and audit save,save,approve,approve,rollback; wrong-state steps 409 CORE_VERSION_STATE; unit-B manager → 404 + denied audit on save/rollback/list; content_creator reads, save 403; bad colour/unknown key 400). `pnpm --filter @lavin/web exec playwright test brand.e2e.ts` 1 passed (real Keycloak + Postgres): edit → save v1, edit → save v2, diff shows tone before/after + pillars added/removed, author approve refused, second user approves v2, axe 0 violations (empty page, with diff, after approval). `pnpm lint` (eslint + depcruise 0 violations), api + web typecheck, api unit 254 passed, web unit 47 passed, i18n 13 passed, `pnpm openapi:diff` 0 problems (143/149).

### T-312b · Brand create/rename UI on /content/brands
Status: done · Size: S · Mode: single · Depends: T-312
Read: `apps/api/src/modules/content`; `apps/web/src/features/content`
Do: owner chose 2026-12-07: brands are managed on `/content/brands` by holders of `content.brand.manage` (no RBAC change, not in admin settings); new read-only `GET /brands/units` (owner approved) = business units in the caller's manage scope without a brand (id, name); web forms create brand (unit + name) and rename (If-Match = version).
Done when: integration: unit-A manager lists only unit A until it has a brand, content creator 403; Playwright: create a brand for a unit and rename it; axe 0.
Evidence: 2026-12-07 — `vitest run content.integration` 8/8 (unit-A manager lists only unit A, unit-B manager only unit B, content creator 403 on /brands/units, unit gone once it has a brand; earlier brand checks still green); `playwright test brand.e2e.ts` 2 passed (real Keycloak + Postgres): super_admin creates a brand for the unit without one via the form (URL → ?brand=, create form gone), renames it (status message, heading, DB name + version 2), axe 0; T-312 flow still green. `pnpm lint` ok (depcruise 0), api + web typecheck, api unit 255, web unit 47, i18n 13, `pnpm openapi:diff` 0 problems (144/150), prettier clean.

### T-313 · Creative brief and idea inbox with duplicate detection
Status: done · Size: M · Mode: single · Depends: T-312, T-304
Read: PRD CNT-002, CNT-003 (search); `modules/tasks` create task; `packages/files`
Do: briefs (goal, audience, channel, format, time budget, constraints, sources) linked to a brand; ideas (text, link, file, voice note, category, tags, priority, owner, source); duplicate candidates by normalized-text trigram + embedding similarity; "idea → task" creates a content task on the content board; UI `/content/ideas`, `/content/briefs`.
Done when: integration: near-duplicate Persian idea (ی/ک, ZWNJ variants) flagged with the original; idea → task appears on the board via the task API; owner scope respected (other BU → 404); Playwright create idea + convert.
Evidence: 2026-12-08 — migration 0043 (`cntn.brief`, `cntn.idea`) applied on fresh Testcontainers DBs and the local DB; `vitest run content-ideas.integration` 5/5 (brief create 201, other unit GET 404, brief for a foreign brand 404; idea "ویدیوی کوتاه: «۵ نکته» برای مشتری‌های جدید!" then "ويديوي كوتاه 5 نكته براي مشتري هاي جديد" (Arabic ی/ک, no ZWNJ, Latin digit, no punctuation) → `duplicate_of_id` = original, score 1, near rewording also listed, unrelated idea none; same text in unit B not matched, unit-B GET → 404 + denied audit row, list shows only its own idea, viewer POST 403; content_creator (`O`) PATCH of the manager's idea 404, own PATCH 200 ETag "2", stale If-Match 412; creator converts own idea → 201 converted + task_id, `GET /tasks/{id}` 200 (title, assignee = creator), card in `GET /tasks/boards/{id}` for the unit-A manager (`B` grant), second convert 409 IDEA_NOT_NEW, PATCH 409 IDEA_CONVERTED, outbox `content.idea.changed.v1` versions 1,2,3). `playwright test idea.e2e.ts` 2 passed (real Keycloak: brief saved; idea saved, Arabic-spelling variant shows the original with ۱۰۰٪ and "likely duplicate", "turn into task" → status converted, link opens the content board with the card; axe 0 ×3). Tasks scope gained `businessUnit` — board, board-extras, task-form, flow-report, lead-merge, attachment, slice integration 30/30; content/brand/asset/marketing integration 29/29; api unit 282, web unit 62, i18n 13; `pnpm lint` ok (depcruise 0); api + web typecheck; `pnpm openapi:diff` 0 problems (171/176).

### T-314 · Asset library with usage rights
Status: done · Size: M · Mode: single · Depends: T-311
Read: PRD CNT-008 (search); `packages/files` (store, scan); permissions `content.asset.view|upload|delete`
Do: assets (image, video, font, file) stored via `packages/files` + ClamAV; metadata: owner, usage rights, licence expiry, tags, aspect ratio (read from file), versions; expired licence → asset blocked from new drafts/publish; signed short-lived download URLs; UI `/content/assets`.
Done when: integration: infected test file (EICAR) rejected; expired-licence asset refused when attached to a draft (409 `ASSET_LICENCE_EXPIRED`); download URL expires; delete without permission 403; Playwright upload + filter by tag.
Evidence: 2026-12-08 — migration 0042 (`cntn.asset`, `cntn.asset_version`) applied on fresh Testcontainers DBs and the local DB; `vitest run asset.integration` 6/6 on real SeaweedFS + clamd stand-in (EICAR upload → 422 FILE_INFECTED, no row; PNG 1080×1920 stored with width/height/aspect 0.5625 and normalized tags, `?tag=` filter returns only it, other unit upload 403; same-kind version 2 ok, woff2 onto an image → 422 ASSET_KIND_MISMATCH; signed URL `X-Amz-Expires=300` downloads the bytes, a 1-second URL is refused by SeaweedFS (403) after expiry; PATCH licence_expires_at in the past → `licence_expired: true` and `assetUse()` → `licence_expired` (the 409 ASSET_LICENCE_EXPIRED on draft attach is wired in T-315, which owns the draft API); unit-B 404 + denied audit, content_creator DELETE 403, manager DELETE 204 then 404 / `missing`). `playwright test asset.e2e.ts` 1 passed (real Keycloak + SeaweedFS: two uploads with tags via the BFF relay, tag filter keeps the 9:16 one, axe 0 twice). packages/files unit (pixel size PNG/JPEG/WebP/GIF/MP4, media/font signatures) green; attachment + knowledge + content + marketing integration 33/33 after the shared `upload.ts`; `pnpm lint` ok (depcruise 0), api/web/files/settings typecheck, api unit 272, web unit 51, i18n 13, settings 29, `pnpm openapi:diff` 0 problems (162/167).

### T-315 · Content drafts: versions, diff, comments, RTL/LTR editor, channel preview
Status: done · Size: M · Mode: single · Depends: T-312, T-314
Read: PRD CNT-005, CNT-007 (search); permissions `content.draft.*`; `packages/ui`
Do: draft per format (article, landing, email, caption, CTA, headline, video script, call script, objection reply, ad copy) with versions; diff between versions; comments with @mention notifications (T-122 notifier); rollback; editor per-block direction (RTL/LTR) and channel preview (length limits, aspect ratio from template); UI `/content/drafts/{id}`.
Done when: integration: 3 versions, diff v1↔v3, rollback; mention creates one notification; edit by non-owner writer (`O` scope) → 404; Playwright: mixed Persian/English text renders in correct order (AT-11 pattern), preview shows channel limit warning; axe 0.
Evidence: 2026-12-08 — owner: no editor library, new keys `content.draft.view|comment`. Migration 0046 (`cntn.draft|draft_version|comment`) on fresh Testcontainers DBs and the local DB (`pnpm db:migrate` → Applied 0046; `pnpm authz:seed` → 133 permissions, +2 keys, +9 grants); tools/db-migrate 14/14. `vitest run content-drafts.integration` 5/5: creator saves v1→v3 (stale If-Match 412; digits kept, ي/ك → ی/ک), diff v1↔v3 = same / changed (words −۵ +۷) / added, rollback to v1 → v4 `restored_from` 1 with v1's blocks, outbox `content.draft.changed.v1` at versions 1–4; a second own-scope creator's save and rollback → 404 + 2 denied audits (GET 200), manager saves, viewer save 403; unit-B manager GET draft/versions/version/diff/comments → 404 + 5 denied audits, comment POST 404 + audit, list empty, create on A's brand 404; viewer create 403; approver's comment mentioning the creator twice + self → one `notification.requested.v1` {to_users:[creator], template `content.mentioned`, draft_id} → notifier → one in-app row; unknown mention 422; viewer comment 403; `people` = owner/manager/approver; image asset saved, after licence expiry save and rollback → 409 ASSET_LICENCE_EXPIRED, unknown or unit-B asset 422 UNKNOWN_ASSET, image without asset 400. `playwright test draft.e2e.ts` 2 passed (real Keycloak + Postgres): form creates a draft and opens the editor; preview: "فروش ویژه Lavin CRM برای نوروز" runs right to left around the isolated "Lavin CRM" (Lavin left of CRM), the LTR block "Sign up today" runs left to right with dir=ltr; a 4100-character block → Bale warning "از سقف ۴٬۰۹۶ …", email channel → none; compare v2↔v3 shows del "ویژه" / ins "بزرگ"; rollback → v4 "بازگردانده از نسخهٔ ۲"; comment posted; axe 0 ×3. Related integration (asset, board-extras, content-core, content-ideas, content, notification, drafts) 38/38; authz integration 11/11 (133 × 16, 528 grants); unit: api 303, web 74, i18n 21, authz 44; `pnpm lint` ok (depcruise 0); api + web typecheck; `pnpm openapi:diff` 0 problems (185/191). Independent review: 7 fixes applied (assets fetched only with asset view, people from refreshed props, one diff budget per request, title normalized before min length, comment list LIMIT 500, server-action input guards, deny/audit/unit-B asset tests).

### T-316 · Content approval process BPM-CONTENT-01 (AT-16)
Status: done · Size: M · Mode: single · Depends: T-315, T-118
Read: `packages/bpmn` design BPM-CONTENT-01; ADR-002; PRD MKT-005, AT-06, AT-16 (search)
Do: draft → review → brand/legal approval → scheduled → published | manual export; every move via Flowable (kanban only `POST /tasks/{id}/transition`); reject requires a reason, keeps all versions and opens a rework task for the writer; approver ≠ author; approved version is frozen (new edit = new version needing approval).
Done when: AT-16 integration: two versions, approver rejects → no publish, reason + history kept, rework task exists; AT-06 still green (drag to "published" refused); author approving own draft → 409; edit after approval → new version back in review.
Evidence: 2026-12-09 — `apps/api` `npx vitest run content-review.integration` (real Flowable 7.2 + migrated DB) 2/2: AT-16 two versions, review card on "published" → 409 `outcome_not_allowed_by_process` (AT-06), rework without reason → 422, with reason → 200, engine open tasks = [`revise`] only (no schedule/publish), rework card assigned to the writer, `GET /drafts/{id}/reviews` keeps submit/review/approve(+reason), both versions kept, writer saves v3 and resubmits → review at v3; author approving own draft → 409 `approver_is_author`, other unit → 404, brand approver scheduling → 403, submit/reviews deny 403 + cross-unit 404, edit after approval → old review `superseded` (run cancelled, stale card → 409 `review_closed`), new review `in_review` at v2. Regression: API `slice`/`task-form`/`content-drafts`/`board`/`content-ideas` integration 5 files 20/20 (slice AT-06 green); worker `p0-processes` + `worker.integration` 10/10; web Playwright `e2e/at-06.e2e.ts` 1/1; `@lavin/bpmn` 16/16; `@lavin/api` unit 310/310; tsc api/worker/facade/web clean; eslint + prettier on changed files clean; `pnpm lint:deps` 0 violations; `openapi:diff` 0 problems; local DB migrated through 0049.

### T-317 · Template studio with per-channel formats, rendered on the worker
Status: done · Size: M · Mode: single · Depends: T-314, T-315
Read: PRD CNT-009, §7.2 render rule (search); permission `content.template.manage`; `apps/worker`
Do: templates for story, carousel, post, email, landing; channel format settings (aspect ratio, safe area, max text) editable in admin settings; render job in `apps/worker` (never in the HTTP request) produces image/HTML into `packages/files`; render status on the draft. Owner decision before coding: render dependency (e.g. `satori` + `@resvg/resvg-js`, or headless Chromium container).
Done when: integration: render a story (9:16) and post (1:1) from one draft, files stored with correct size; text outside safe area → validation error; API returns 202 + job id, no render in request (test asserts handler time < 200 ms); template change by writer without permission → 403.
Evidence: owner chose satori (+ @resvg/resvg-js, MPL-2.0 unmodified). worker `content-render.integration` 3/3: one draft → story PNG 1080×1920 + post PNG 1080×1080 read back from SeaweedFS (IHDR); POST /drafts/{id}/renders = 202 + job id, handler < 200 ms (inject timing), worker job draws; text too big for the safe area → render failed TEXT_OUTSIDE_SAFE_AREA (worker, measured), over max_text → 422 TEXT_TOO_LONG (API); writer POST/PATCH /templates → 403, other unit → 404, new layout = template version 2. API integration admin-settings/content-drafts/content/content-review 17/17; unit api 323 (+6 render-pages), worker 13, settings 29, web content 23; tsc api/worker/web/settings clean; eslint clean; lint:deps 0; openapi:diff 0 problems (200/205); audit:licenses all allowed (589 pkgs); audit:security no high (1 low + 4 moderate, dev-only, unchanged); Persian story render checked by eye and pixel-equal to Chromium for «» / brackets / digits. Local DB migrated to 0050.

### T-318 · AI ideation and copy variants with Brand Core retrieval and source guard
Status: done · Size: M · Mode: single · Depends: T-307, T-313, T-315
Read: PRD CNT-004, CNT-005, §7.2 (search); epics E12 AC (fact guard)
Do: "generate ideas" from a brief and "generate variants" for a draft (format + count); context = Brand Core version + approved knowledge documents via T-305; output saved as a draft version marked `ai_generated` with prompt/model version and source refs; human accepts before it enters review; guard refuses to store any fact claim (number, quote, customer statement, product claim) without a source reference.
Done when: integration (real local model): variants saved with source refs and trace; a generated claim without source is stored flagged/removed, never silently (guard test with a stubbed model output); forbidden word from Brand Core never in stored variant; user without `content.draft.create` → 403.
Evidence: 2026-12-09 — endpoints (additive, content.draft.create): `POST /briefs/{id}/ideas/generate` {count 1–5} and `POST /drafts/{id}/variants` {count 1–3}; migration 0058 (`ai` jsonb on `cntn.draft_version` and `cntn.idea`) applied on fresh Testcontainers DBs and the local DB (`pnpm db:migrate` → Applied 0058); tools/db-migrate vitest 14/14. Context = the brand's approved Brand Core (text block; key messages = citable sources) + the caller's approved knowledge via T-305 retrieval; prompts `content.ideas` / `content.variants` from the prompt registry; guard `ai/guard/claims.ts` (numbers, quotes, customer statements, product claims need a cited existing source holding their numbers; sentences with a Brand Core forbidden word removed; counts + flags returned, stored in `ai`, added to the trace). `claims.test` 5/5. `vitest run content-ai.integration` 4/4 on the real gateway + Ollama qwen2.5:7b/bge-m3: variant → version 2 with ai {prompt_key content.variants, prompt_version 1, model_version, trace_id, brand_core_version 1, sources (brand_core/knowledge) non-empty}; trace row has the activated prompt_version_id and retrieval ids; versions list shows ai on v2 and null on v1; no forbidden word stored; submit → 409 AI_VERSION_NOT_ACCEPTED, rollback to v2 (person accepts) → v3, submit 202, variants during the open review → 409 REVIEW_OPEN; ideas from a brief → inbox rows source `ai`, brief linked, ai.prompt_key content.ideas; stubbed model output (guard test): `۵۰٪` claim without source and the sentence with «ارزان» removed, flags [uncited_claim_removed, forbidden_word_removed], removed {1,1}, sources = the cited key message only, stored text = the cited sentence; a second variant the guard emptied → `skipped` with its flag and nothing stored; both trace rows carry the flags; brand_approver (no content.draft.create) 403 on both. Regression `content-drafts content-ideas content-review` + `assist guardrails` integration green. `pnpm lint` ok (depcruise 0), `pnpm typecheck` 23/23, api unit 348, `pnpm openapi:diff` 0 problems (220/225).

### T-319 · Brandguard check before approval
Status: todo · Size: M · Mode: single · Depends: T-318, T-316
Read: PRD CNT-006 (search); epics E12.F5; ADR-004 §7
Do: brandguard = deterministic checks (forbidden words, required legal text, CTA list, uncited claims, asset licence/rights) + local LLM tone check with a versioned rubric; result (pass/warn/fail + reasons per check) stored on the draft version; approval transition blocked on `fail`; judge interface ready for EVAL judges (E15) without calling EVAL yet.
Done when: integration: draft with forbidden word → fail with reason, approval 409; clean draft → pass; reasons visible in the approval UI (Playwright); re-check after edit runs once per version.
Evidence:

### T-320 · `mktg` schema: workspace, campaign, touchpoint API
Status: done · Size: M · Mode: single · Depends: T-301
Read: ADR-008; database instructions; PRD MKT-001, MKT-002 (search); permissions `marketing.campaign.*`
Do: migration `mktg.workspace` (goal, market, personas, budget, KPIs, owner, period), `mktg.campaign`, `mktg.touchpoint` (channel, content draft ref, schedule) with `tenant_id`, `business_unit_id`, `version`; API `/marketing/workspaces`, `/marketing/campaigns`, `/campaigns/{id}/touchpoints`; events `marketing.campaign.*.v1`; ETag/If-Match.
Done when: `pnpm db:migrate` on fresh DB + db-migrate integration green; API integration: create/edit with 412 on stale version; marketing_specialist of BU-A cannot see BU-B campaign (404 + audit); viewer edit → 403; openapi:diff updated.
Evidence: 2026-12-08 — migration 0041 (`mktg.workspace|campaign|touchpoint`) applied on fresh Testcontainers DBs and the local DB (`pnpm db:migrate` → Applied 0041); tools/db-migrate vitest 14/14; `vitest run marketing.integration` 5/5 (workspace create 201 + ETag, other unit 403; campaign create + PATCH If-Match "1"→200 ETag "2", stale 412, bad period 422; unit-B marketing_manager GET → 404 + denied audit, list empty, create into A workspace 404; team viewer reads 200, PATCH 403; content_creator create 403; touchpoints create/patch/412/unknown account 422, unit-B 404; outbox `marketing.{workspace,campaign,touchpoint}.{created,updated}.v1` at row versions). `pnpm lint` ok (depcruise 0), api typecheck ok, api unit 265 passed, `pnpm openapi:diff` 0 problems (155/160).

### T-321 · UTM builder, self-hosted short links, lead forms and landing pages
Status: done · Size: M · Mode: single · Depends: T-320, T-105
Read: PRD MKT-002, SALE-001 (search); `modules/crm` intake + idempotency; `modules/consent`
Do: UTM builder per touchpoint (normalized params); short links `mktg.short_link` + public redirect `GET /l/{code}` (rate limited, click event without PII, bot filter) ; lead capture form definition per campaign → existing lead intake with UTM, campaign id, consent text + address; landing page content from Payload served by `apps/web`. Owner decision before coding: public short-link domain/base URL.
Done when: integration: click on short link → 302 + one click row; unknown code → 404; burst over limit → 429; form submit creates a lead with campaign/UTM/consent (address stored); duplicate submit with same Idempotency-Key → one lead; Playwright landing page renders RTL.
Evidence: 2026-12-09 — owner: short-link base = tenant setting the admin edits (`marketing.short_link_base_url`, default `LAVIN_WEB_URL`). Migration 0051 (`mktg.short_link`, `mktg.link_click`, `mktg.lead_form`) applied on fresh Testcontainers DBs and the local DB (`pnpm db:migrate` → Applied 0051); tools/db-migrate vitest 14/14. `vitest run short-link.integration` 5/5 (touchpoint UTM normalized ` Social Post `→`social_post`, `بنر يك`→`بنر_یک`; link target carries utm_source=bale/utm_campaign=nowruz_sale over the old utm_source, `marketing.short_link.created.v1`; public 302 Location = target + one click row `is_bot=false`, TelegramBot/curl → 302 + `is_bot=true`, list clicks 1 / bot_clicks 2; unknown and malformed code 404; 60 requests from X-Forwarded-For 203.0.113.7 via trusted proxy then 429 RATE_LIMITED while 203.0.113.8 still 302; unit-B manager 404 + denied audit, viewer POST 403, ftp target 400; admin sets the setting → links print on the new base, old code still 302). `vitest run lead-form.integration` 6/6 on real Corteza (landing draft of another format 422 UNKNOWN_LANDING_DRAFT, form 201 ETag "1" 10-char code, content_creator 403, unit-B marketing manager GET/PATCH 404 + denied audits; public form = fields + consent text + approved v1 text blocks without the image, not the unapproved v2; unknown code 404; submit with Idempotency-Key 201, same key 200, same key other body 409 IDEMPOTENCY_KEY_REUSED, one lead: source form, campaign_id, utm {bale, nowruz_sale}, owner = campaign owner, team A; consent rows email `sara@example.com` + sms `+989121234567` granted with the consent text, lead consent_id = email row; audit `crm.lead.create` actor system `lead_form:<id>`; missing required 422 FIELD_REQUIRED, extra field 422 FIELD_NOT_IN_FORM; PATCH stale 412, closed → public GET/submit 404). Playwright `landing.e2e` 3/3 (`/f/<code>`: html dir=rtl lang=fa, approved text only, ltr block keeps dir=ltr, required/optional labels, consent unticked, axe 0 serious/critical; submit goes through the server action to the API; `/l/<code>` 302 to target + one click, unknown 404, unknown form 404). Regression `vitest run lead-intake recording marketing segment settings` (+ new) 8 files 38/38. `pnpm lint` ok (depcruise 0), `pnpm typecheck` 23/23, api unit 331 passed, web 77, settings 29, i18n 21, `pnpm openapi:diff` 0 problems (208/213).

### T-322 · Segment builder with allowed-audience preview
Status: done · Size: M · Mode: single · Depends: T-320
Read: PRD MKT-003 (search); `modules/consent`; broadcast (T-211); permission `marketing.segment.manage`
Do: saved segment rules (CRM fields, activity, consent per channel, date ranges, channel) compiled to parameterized SQL over projections; preview = count of contacts allowed (consent + frequency cap + scope) and sample without PII for roles lacking the field grant; broadcast and campaigns target a segment version.
Done when: integration: rule with consent filter excludes opted-out contacts; preview count equals the recipients the broadcast fan-out would use (same function); SQL injection attempt in a rule value is harmless; analyst preview has no phone/email.
Evidence: 2026-12-08 — migrations 0047 (`mktg.segment` + immutable `mktg.segment_version` (app role has no UPDATE/DELETE), FK `touchpoint.segment_version_id`, `chnl.broadcast.segment_version_id`, contact_ids cap 10000) and 0048 (consent/identity by-contact indexes) applied on fresh Testcontainers DBs and the local DB (`pnpm db:migrate` → Applied 0047, 0048); tools/db-migrate vitest 14/14; `vitest run segment.integration` 5/5 (consent rule drops opted-out + unconsented: preview matched 6→4, allowed 3, cap 1; admin preview of the saved version → broadcast with `segment_version_id` → contact_count = matched, approve, fan-out → requested recipients = exactly the 3 previewed contacts; bale segment on email account 422 SEGMENT_CHANNEL_MISMATCH, both audiences 400; hostile values (`x' OR '1'='1`, `'); DROP TABLE mktg.segment; --`, `%`, `_`, `\`) × eq/contains/starts_with → 200 matched 0, saved hostile segment matched 0, bad field name / non-integer last_days 400, `mktg.segment` intact; analyst (unit A) preview matched 3 / allowed 2, sample has names and no phone/email, admin sample has both; analyst create 403, unit-B manager GET/preview 404 + 2 denied audits; PATCH If-Match "1" rules → version 2 / current_version 2 / new version id, stale 412, rename → version 3 keeps current_version 2, versions [2,1], `?version=1` preview matched 4, outbox `marketing.segment.created.v1@1, updated.v1@2, updated.v1@3`, UPDATE of a version as app role → permission denied; touchpoint with the email version 201, bale 422 SEGMENT_CHANNEL_MISMATCH, unknown 422 UNKNOWN_SEGMENT_VERSION); regression `broadcast.integration` 2/2 + `marketing.integration` 5/5 on the set-based fan-out. `pnpm lint` ok (depcruise 0 violations), `pnpm typecheck` 23/23, api unit 309 passed, `pnpm openapi:diff` 0 problems (191/197).

### T-323 · Shared Jalali calendar for campaigns and content
Status: done · Size: M · Mode: single · Depends: T-320, T-316
Read: PRD MKT-004, CNT-010 (search); `packages/ui` Calendar; `packages/i18n`
Do: `GET /calendar/items?from&to` merging touchpoints and content items (scheduled/published) under the caller's scope; drag to reschedule calls the owning API (touchpoint PATCH / BPM transition), never a direct write; day/week/month Jalali views + editorial kanban; batch production: select ideas → create drafts for one campaign.
Done when: integration: items outside scope absent; reschedule of approved content goes back through approval if the date passes a frozen rule; Playwright month view shows correct Jalali dates around Nowruz and an RTL drag; axe 0.
Evidence: 2026-12-09 — `content-calendar.integration` 3/3 (other-unit and out-of-range items absent, approver sees content not editable, agent 403, 63-day range 422; schedule +10 d → reschedule +12 d = `publish:rescheduled` time change only; move into the 48 h freeze window → `reapproval` → status in_approval, open task `approve`, board move `rescheduled` there 409 `reapproval_required`; approver approves → scheduled again; stale If-Match 412, approver 403; batch drafts: hidden campaign 422 UNKNOWN_CAMPAIGN, other unit 404, 2 drafts with campaign_id/idea_id); content-review/drafts/ideas + marketing integration 17/17; Playwright `calendar.e2e.ts` 3/3 (Esfand 1405 month ends on 29, cell 1406-01-01 reads «۱ فروردین ۱۴۰۶», touchpoints on their Tehran days, pointer drag right→left from 1405-12-29 to 1406-01-02 → PATCH, DB `2027-03-22T06:30Z` version 2, axe 0 on month and kanban); unit: web calendar/content/lib 40, i18n 21, settings 29, bpmn 16; api + web tsc clean, ESLint clean, `openapi:diff` 0 problems, `lint:deps` clean; migration 0052 applied locally.

### T-324 · Publish to Bale/Rubika or manual handoff with evidence
Status: done · Size: M · Mode: single · Depends: T-316, T-201, T-205
Read: PRD CNT-014, MKT-006, MKT-007, AT-04, E2E-03 step 4–5 (search); channel capability matrix (T-201); permission `content.draft.publish`
Do: publish job at schedule time: channel account with verified `post` capability → native publish, store real receipt; otherwise build an export bundle (text + rendered files) and open a "manual publish" task; done only when a user uploads evidence (link/screenshot); failure state visible; never mark success without receipt/evidence.
Done when: integration (stand-in Bale + Rubika without post capability): Bale post → receipt stored; Rubika → manual task with bundle, item stays `awaiting_manual` until evidence; worker crash during publish → one post (AT-13 pattern); user without publish permission → 403.
Evidence: 2026-12-09 — `content-publish.integration` 4/4 (Bale stand-in, verified channel_post: nothing due before the time, publish card drag → 409 publication_pending, at the time → one `sendMessage` to @lavin_news, receipt `70xx` stored, review `published` with step publish:published by the requester, re-settle + job → still one post; Rubika without channel_post: `awaiting_manual`, bundle text, error UNSUPPORTED_CAPABILITY: channel_post, card «انتشار دستی: … در @lavin_rubika», no send request, stays awaiting, publish drag → 409, evidence approver 403 / other unit 404 / http 400 / unknown attachment 422 / https 200 → published manual, second → 409, manual card in «منتشر شد», review `exported`; AT-13: child sender SIGKILLed while the stand-in holds sendMessage → redelivery + job → 1 post, still publishing; markStuckSends → failed `stuck: …`, still 1 post; evidence → published, review exported; targets: approver/agent 403, other unit 404, UNKNOWN_ACCOUNT, UNKNOWN_RENDER, bad chat id 400, agent list 403); content-review 2/2 (after narrowing the rule to the publish card), content-calendar/slice/task-form/drafts/ideas 20 passed; worker.integration 4/4 (health lists content-publish); unit: api 337, gateway 9, worker 13, i18n 21; api/gateway/worker tsc clean, ESLint clean, `openapi:diff` 0 problems (214/219), `lint:deps` clean; migration 0053 applied locally.

### T-324b · Publication follow-ups: close retry, dead-lettered sends, calendar lock
Status: done · Size: S · Mode: single · Depends: T-324, T-325
Read: `apps/api/src/modules/content/publish-job.ts`, `publication-close.ts`, `review-hook.ts`; `packages/events/src/consumer.ts` (dead letters)
Do: owner chose 2026-12-09 (T-324 gaps): (1) a publish card whose automatic close failed is retried by the worker until it closes (requester access stays as is: no service actor, no token groups — owner chose the cheap path); (2) a native send whose `message.send.requested.v1` was dead-lettered shows the error on the publication, which stays `publishing` (a DLQ replay may still post); (3) a calendar move (`rescheduled`/`reapproval`) is refused once any of the review's publications has started.
Done when: integration: requester disabled at receipt time → review stays scheduled, re-enabled → next close pass publishes the review; poison send → dead letter → publication `publishing` with `dead_lettered` error, no success; publication in flight → `POST /drafts/{id}/schedule` 409 TRANSITION_REJECTED `publication_started`; T-324 tests still pass.
Evidence: 2026-12-09 — `content-publish.integration` 7/7 (T-324 4 + T-324b 3): requester disabled when the Bale receipt arrives → publication `published`, review stays `scheduled`; re-enabled, `retryPublishCloses` within the minute → still scheduled, after 2 min (fake clock) → review `published`, last step publish:published by managerA; stand-in refuses `@lavin_gone` → sender throws, publication `publishing` error `failed: … chat not found`, dead letter written (as the NATS consumer after maxAttempts) → error `dead_lettered: BotApiError: sendMessage failed: chat not found`, status still `publishing`, no provider_ref/evidence, next job false, review `scheduled`; calendar move +12 d before the time → 200, after the job started the post → `POST /drafts/{id}/schedule` 409 TRANSITION_REJECTED `publication_started`, then the post goes out once and the review ends `published`. content-review 2/2, content-calendar 3/3 (first run died in setup with Windows 0xC0000409, rerun passed), campaign 4/4, worker.integration 4/4 (health list + `content-publish-close`; also the 4 T-325 jobs it was missing: campaign-review-starter, campaign-run, external:campaign.start|finish). Unit: api 339 (+1 skipped), events 4, worker 13; tsc events/api/worker clean; ESLint clean; lint:deps 0 violations; openapi:diff 0 problems (216/221; 409 detail list + `publication_started`).

### T-324c · Publish time per target
Status: done · Size: S · Mode: single · Depends: T-324b
Read: `apps/api/src/modules/content/publications.ts`, `publication-routes.ts`, `publication-schema.ts`, `publish-job.ts`
Do: owner asked 2026-12-09 for a separate time per channel: nullable `cntn.publication.publish_at` (NULL = the review's time); a target goes out at the later of its own time and the review's (never before the approved time); create takes optional `publish_at` (future, not before the review's time, else 422 PUBLISH_TIME_TOO_EARLY); `PATCH /publications/{id}` (content.draft.publish, If-Match = publication version) changes or clears it while `scheduled` (409 NOT_RESCHEDULABLE otherwise, 412 stale); the publish card ends only after the last target.
Done when: integration: Bale A at the review time + Bale B 8 h later → at the review time only A posts, review stays scheduled; B's time → B posts once, review `published`; time before the review's → 422; stale If-Match 412; approver 403, other unit 404; PATCH after B started → 409.
Evidence: 2026-12-09 — `content-publish-time.integration` 1/1: review at +10 d; target @lavin_morning (no own time, publish_at null) + @lavin_evening at review−1 h → 422 PUBLISH_TIME_TOO_EARLY, at review+8 h → 201; PATCH stale If-Match 412, approver 403, other-unit manager 404, review−2 h 422, review+6 h → 200 version+1; at the review time (fake clock) only @lavin_morning posts (1), evening stays `scheduled`, review `scheduled`; evening's time (fake clock) → publishing, PATCH → 409 NOT_RESCHEDULABLE, then one post and the review ends `published`. content-publish 7/7, campaign 4/4 (touchpoint publications unchanged); unit api 340 (+1 skipped); tsc api clean; ESLint clean; lint:deps 0; openapi:diff 0 problems (217/222). Migration 0055 not applied to the local DB: `pnpm db:migrate` stops because 0054's stored checksum differs from the committed file (edited after it was applied in T-325; schema compared object by object and identical) — the owner then approved re-syncing that checksum: `Applied: 0055_add_publication_time.sql`.

### T-325 · Campaign approval and scheduled run
Status: done · Size: M · Mode: single · Depends: T-322, T-324
Read: PRD MKT-005 (search); BPM-CONTENT-01 pattern; `packages/bpmn`; permissions `marketing.campaign.approve|publish`
Do: BPM process for campaigns (draft → review → legal/brand → scheduled → running → done) exported to `workflows/`; touchpoints start only when the campaign is approved and their content is approved; scheduled touchpoints call T-324 publish or T-211 broadcast with the segment.
Done when: integration: unapproved campaign touchpoint never sends; approved one sends at schedule (fake clock) exactly once; reject keeps history + reason; approver ≠ creator.
Evidence: 2026-12-09 — `campaign.integration` 4/4 (Flowable 7.2 + listener, BPM-CAMPAIGN-01 + BPM-CONTENT-01, Bale Bot API stand-in, fake clock): draft/in_review/in_approval runs send nothing; unknown content 422, double submit 409 CAMPAIGN_NOT_DRAFT, touchpoint PATCH after submit 409 CAMPAIGN_LOCKED; owner approve 409 approver_is_author, brand approver 403, reject without reason 422, with reason → `rejected` + step history with reason, touchpoint stays planned, 0 posts; approved campaign (approved_by = 2nd manager) not due → false, start timer → `campaign.start` job → running, at the time 2 runs (one channel post via publication, one segment broadcast) + 1 waiting (content not approved) → exactly 1 post to @lavin_campaign and 1 DM to the consented contact, repeats send nothing; end card → `campaign.finish` → completed with 6 steps; rework: other unit 404 on submit/steps/card, no edit 403, no view 403, period change in rework 409 REWORK_FIELD_LOCKED, co-editor (changed a touchpoint) refused as approver, 3rd manager approves, cancel needs reason, cancelled campaign never sends. Regression: broadcast, content-calendar, content-publish, content-review, lead-form, marketing, segment, short-link 8 files / 32 tests passed. Unit: api 339 passed / 1 skipped, bpmn 16, worker 13. typecheck api/worker/bpmn clean; eslint clean; `pnpm lint:deps` 0 violations; `pnpm openapi:diff` 216 of 221, 0 problems; `pnpm workflows:export` wrote BPM-CAMPAIGN-01; local DB migrated through 0054. Independent review: 7 findings fixed (rework timers, author rule, run paging, supersede cancel, unused exports, candidate group) — brand_approver role question left to the owner.

### T-326 · Marketing workspace and campaign UI
Status: done · Size: M · Mode: single · Depends: T-321, T-325
Read: frontend instructions; `packages/ui`; API from T-320..T-325
Do: `/marketing` workspaces, campaign detail (touchpoints, UTM/short links, form builder, segment picker with preview, approval status, history); i18n, RTL.
Done when: Playwright: create workspace → campaign → touchpoint with short link → submit for approval → second user approves; forbidden page for users without `marketing.campaign.view`; axe 0.
Evidence: 2026-12-09 — Playwright `marketing.e2e.ts` 3/3 (real Keycloak, Flowable 7.2 + BPM-CAMPAIGN-01, marketing/content/tasks APIs with the campaign card hook; run twice, 2.5 m and 2.1 m): support_agent on `/marketing` → forbidden page, axe 0; breakglass creates workspace (Jalali 1406/01/01–1406/03/31, unit from its brand, budget) → campaign (1406/01/10–1406/02/10) → touchpoint (chat @lavin_news, segment picked + preview «۰ مخاطب», 1406/01/15 10:30 Tehran, UTM `Bale`/`Nowruz Sale` shown normalized `utm_source=bale · utm_campaign=nowruz_sale`) → short link (`<web>/l/…`, target carries the UTM) → lead form → «ارسال برای تأیید» → status in_review; axe 0 on `/marketing`, the workspace and the campaign page; second marketing_manager of the unit sees «بازبینی کمپین» on the campaign page → «بازبینی شد» → in_approval → «تأیید برند و حقوقی کمپین» → «تأیید شد» → scheduled, 3 history steps, DB `approved_by` = that user. Unit: web 88 (campaign-model 11 new: Tehran time on a Jalali day, bodies, decisions per stage), i18n 21 (key parity with 112 new keys). `pnpm lint` (eslint + depcruise 0 violations), web + api typecheck clean.

### T-327 · Content performance metrics with provenance
Status: done · Size: S · Mode: single · Depends: T-324, T-321
Read: PRD CNT-013, AT-15 provenance rule (search)
Do: per published item: impressions/clicks/leads/conversions from available sources (channel API stats when the connector offers them, short-link clicks, leads/deals with campaign UTM); each number stores source + fetched_at; missing source shown as `unknown`, never 0.
Done when: integration: item with short-link clicks and one lead shows clicks=n (source `short_link`), leads=1 (source `crm`), impressions `unknown` for Rubika; API never returns a metric without provenance.
Evidence: 2026-12-09 — migration 0056 (`mktg.content_metric`: one row per publication × metric, either value+source (`channel_api|short_link|crm`) or reason (`channel_statistics_unavailable|no_short_link|no_campaign`), CHECK forbids a value without a source) applied on fresh Testcontainers DBs and the local DB (`pnpm db:migrate` → Applied 0056); tools/db-migrate vitest 14/14. `vitest run content-metrics.integration` 4/4 (manual Rubika target of a draft whose touchpoint has a short link with 2 human + 1 bot clicks and one lead with the campaign UTM: clicks 2 `short_link`, leads 1 `crm`, conversions 0 `crm`, impressions `unknown` `channel_statistics_unavailable`, every known metric has fetched_at; Bale target without touchpoint/campaign: clicks `unknown` no_short_link, leads/conversions `unknown` no_campaign — never 0; second run after one more click and the lead converted: clicks 3, conversions 1, still 8 rows (upsert); unit-B manager items [] and content_creator 403). Worker job `content-metrics` (every 15 min, 90-day window): `worker.integration` 4/4 (health lists it). `pnpm lint` ok (depcruise 0), `pnpm typecheck` 23/23, api unit 341 passed, worker unit 13, `pnpm openapi:diff` 0 problems (218/223).

### T-328 · Analytics data model
Status: done · Size: M · Mode: single · Depends: T-320, T-111
Read: ADR-008 analytics section; `sale.deal` view (0009); `modules/crm` reports; epics E16.F1
Do: materialized views in owning schemas (`sale`, `mktg`, `care`) for funnel by campaign/channel/team/day, lead source, campaign touch facts; worker refreshes concurrently on a schedule and on relevant events (debounced); every row keeps tenant/BU/team/owner for scope filtering.
Done when: db-migrate integration on fresh DB; refresh job integration: new lead with UTM appears after refresh; concurrent refresh does not block reads; row counts match base tables in a seeded test.
Evidence: 2026-12-09 — migration 0057: `sale.crm_record.created_at` (projector writes Corteza's createdAt), materialized views `sale.lead_daily` (leads per tenant-local day × unit/team/owner × campaign × channel (UTM source, else lead source) × source × status) and `mktg.campaign_touch` (one row per lead record naming an existing campaign; a lead merged into another is a touch of the kept lead; campaign unit/team/owner), unique keys for CONCURRENTLY, SECURITY DEFINER `sale|mktg.refresh_analytics()` (EXECUTE to the app role only), SELECT-only grants; applied on fresh Testcontainers DBs and the local DB (`pnpm db:migrate` → Applied 0057); tools/db-migrate vitest 14/14. `vitest run analytics.integration` 6/6 (views empty until refreshed; after refresh sum(leads) 5 = live leads in `sale.crm_record`, by status converted 1/new 3/qualified 1, touches 3 = leads 1, 2 and the merged 7 (not the bad/unknown campaign ids, not the deleted unmerged lead); rows carry unit/team/owner (team B → unit B), 21:00 UTC lands on the next Tehran day, ` Bale ` → channel `bale`, missing created_at falls back to changed_at; merged lead 7 → lead_record_id 3 with the upper-case campaign id matched; new lead with UTM rubika/post absent before and present after the refresh (daily 5→6, touch row with utm_medium post); while a refresh transaction holds its lock a reader with lock_timeout 2s reads the old rows (6/4) and a projection INSERT goes through; app role `REFRESH MATERIALIZED VIEW` → must be owner, DELETE refused). Worker job `analytics-refresh` (every 15 min) + consumer `analytics-changes` (`crm.lead.changed.v1`, `marketing.campaign.created|updated.v1` → one refresh 30 s after the first event of a burst): `analytics-refresh.test` 2/2 (fake timers: refresh at start, 50 events → one refresh at 30 s, next at the 15-min schedule); `worker.integration` 4/4 (health lists both). `crm-hardening.integration` 5/5 on real Corteza (projected created_at = Corteza createdAt for 30 leads). Regression `deal-reports timeline content-metrics` integration green (18/18 with analytics). `pnpm lint` ok (depcruise 0; channel loops moved to `channel-jobs.ts`, jobs.ts back under 300), `pnpm typecheck` 23/23, api unit 341, worker 15, crm-adapter 10, `pnpm openapi:diff` 0 problems.

### T-329 · Campaign cost and ROI with provenance (AT-15)
Status: blocked · Size: M · Mode: single · Depends: T-328, T-327
Read: PRD AT-15, MKT-008 (P1 parts excluded) (search); permission `analytics.financial.view`
Do: cost entries per campaign/touchpoint (manual or CSV import with source + period); `GET /reports/marketing/roi`: CPL, conversion rate, revenue from won deals, attribution (first-touch and last-touch over UTM/campaign ids); every figure has provenance; leads without attribution counted as `unknown`. Owner decision before coding: default attribution model shown first (first-touch or last-touch).
Done when: AT-15 integration on a full seeded campaign: CPL/conversion/attribution equal hand-computed values; unknown bucket shown; user without `analytics.financial.view` gets no cost/revenue fields; CSV import with bad rows → row-level errors, nothing partial.
Evidence:

### T-330 · Sales and marketing dashboard with drilldown and scope
Status: todo · Size: M · Mode: single · Depends: T-328, T-329
Read: PRD MKT-012, SALE-009 (search); epics E16 AC; permissions `analytics.dashboard.view|configure`; frontend instructions; dataviz guidance
Do: `/analytics` dashboard: KPI tiles, funnel, lead sources, campaign performance, stage velocity, win/loss reasons, agent activity, overdue; filters time (Jalali)/channel/campaign/team; drilldown to the record list under the caller's scope; field policies applied (analyst sees no PII).
Done when: integration: analyst response contains no phone/email/name fields without grant; team-scoped manager sees only own team totals; Playwright: filter + drilldown + Jalali range; axe 0.
Evidence:

### T-331 · Export with RBAC and PII masking
Status: todo · Size: S · Mode: single · Depends: T-330
Read: epics E16.F3; permission `analytics.data.export`; `packages/files`
Do: export of any dashboard table/drilldown as CSV (UTF-8 BOM for Excel, Jalali dates) built by a worker job, masked by field policy, stored via `packages/files` with a short-lived link; every export audited with filter + row count.
Done when: integration: export without permission → 403; analyst export has masked PII columns; link expires; audit row has row count; 50k-row export completes without blocking the API (job).
Evidence:

### T-332 · E2E-03 acceptance: idea to publish on Rubika
Status: todo · Size: S · Mode: single · Depends: T-319, T-324, T-327
Read: PRD §17 E2E-03; `docs/acceptance-evidence/E2E-02.md` (format)
Do: one integration/E2E test chaining idea → brief + Brand Core → AI variant → brandguard → writer + brand manager approval → Rubika manual handoff with evidence and Bale native publish → metrics with provenance; write `docs/acceptance-evidence/E2E-03.md`.
Done when: the E2E test passes end to end on the local stack; evidence file lists commands, outputs and trace ids; no step marked success without receipt/evidence.
Evidence:

### T-333 · AT-12 offline acceptance for F4
Status: todo · Size: S · Mode: single · Depends: T-310, T-332
Read: PRD AT-12 (search); compose networks
Do: test run with the stack on an internal-only network (no egress): CRM edits, content drafting + approval, BPM transitions and local-model chat work; outbound channels show `queued`/`failed` clearly; record evidence `docs/acceptance-evidence/AT-12.md` (EVAL part added in F5).
Done when: scripted run passes with egress blocked (proved by a failing external curl inside the API container); channel sends end `failed` with reason, not success.
Evidence:
"""

## Phase FA — Admin control plane and languages (owner request 2026-12-08)

Goal: a system admin sets every runtime setting through admin forms, with no code or file edits; users pick their UI language and admins edit translations (PRD §13, NFR-003). Findings and rules: `docs/agent/ADMIN-CONFIG-AUDIT.md`. Wave 1 (T-341…T-344) runs after T-313 and before T-315; wave 2 (T-345…T-353) after T-333 and before T-400. Owner approved the scope; show each task's new endpoints in its plan before coding.

### T-340 · Admin configuration audit
Status: done · Size: S · Mode: single · Depends: —
Read: PRD §13, NFR-003; `env.example`; `packages/settings/src/catalog.ts`
Do: trace every env variable to its readers, list admin pages/APIs, compare with PRD §13; decide bootstrap vs runtime tier; create tasks for the gaps.
Done when: `docs/agent/ADMIN-CONFIG-AUDIT.md` exists and every ❌/⚠️/💤 row has a task.
Evidence: env map script over apps/services/packages (72 variables traced); report with 31 rows; tasks T-341…T-353 added.

### T-341 · Channel accounts admin page
Status: done · Size: M · Mode: single · Depends: T-202
Read: ADMIN-CONFIG-AUDIT.md; `apps/api/src/modules/channels/routes.ts`, `schema.ts`, `test-route.ts`; `apps/web/src/features/cti` (pattern to copy)
Do: web `/admin/channels` (nav needs `channels.account.view`): list (provider, name, mode, status, health, verified capabilities, webhook URL, credential fingerprint); create form (bale/telegram/email; token or SMTP/IMAP fields write-only); edit = new version; "test connection" with optional test recipient/channel → shows each capability result → activate; version list with rollback. `notify.email_account`/`notify.bale_account` settings get an account picker instead of a raw uuid. All text via i18n keys. Rubika/webchat creation needs a public API change → ask the owner before adding it.
Done when: e2e against a stub Bot API: create Bale account → test → active, token never returned or shown; user without `channels.account.configure` gets 403 on actions; `pnpm lint && pnpm typecheck` + web tests pass. With an owner token this page's test is also the T-022 live check.
Evidence: 2026-12-08 — `playwright test channels.e2e.ts` 2 passed (twice; one earlier repeat failed at container health check before any step) against real Keycloak + channels API + a Bot API stand-in: break-glass (super_admin) creates a Bale account → "not active yet", token input cleared after save; test with chat id 42 → "version active", passing checks listed, status active, verified `text` shown, sendMessage reached the stand-in, page HTML never contains the token; axe 0 ×2; `/admin/settings/notify.bale_account` offers the account by name (account picker). Second test: edit → pending v2, role swapped to viewer in the DB, "run test" → API 403 shown as "no access", versions stay active/pending. web unit 68 (account-model 6), i18n 13 (fa/en same keys); `pnpm lint` ok (depcruise 0); api + web typecheck. No API change (rubika/webchat creation still needs the owner's OK — STATE open question); T-022 live check still needs an owner token.

### T-342 · UI language per user and per tenant
Status: done · Size: M · Mode: single · Depends: T-016, T-017
Read: NFR-003 (PRD search); `packages/i18n/src/messages.ts`, `text.ts`; `apps/web/src/app/layout.tsx`, `lib/me.ts`; `modules/orgs`
Do: locale = user choice → tenant `org.locale` → `fa`. Store the user choice on `orgs.user_profile` (migration), `GET /me` returns `locale`, `PUT /me/locale` (own only, Zod enum). Web: `<html lang dir>` from the resolved locale, server helper `getT()` and client provider/hook `useT()`, language switcher in the header; numbers/dates follow the locale (fa = Persian digits + Jalali, en = Latin digits + Gregorian), stored times stay UTC.
Done when: unit test of the resolution order; integration test `PUT /me/locale` (own allowed, no other user); e2e: switch to English → layout LTR, header text English, choice kept after sign-out/in; tenant default applies to a user without a choice.
Evidence: 2026-12-08 `pnpm --filter @lavin/i18n test` 14/14 (resolveLocale order: user → tenant → fa); `vitest run src/me-locale.integration.test.ts` 3/3 (fa fallback, tenant `org.locale`=en, own choice wins for that user only + audited, `user_id`/unknown locale → 400, other user untouched); `playwright test e2e/locale.e2e.ts` 1/1 (tenant en → LTR + English header, switch to فارسی → RTL, kept after sign-out/in, back to English → LTR, axe clean); also `e2e/at-11` + `e2e/session` green, api 283 + web 63 unit tests, typecheck/eslint/prettier clean, `pnpm openapi:diff` 0 problems (`PUT /me/locale` added).

### T-343 · Locale-aware text in every web page
Status: done · Size: M · Mode: single · Depends: T-342
Read: T-342 evidence; `apps/web/src/features/*` (search `t(`)
Do: replace every `t(key)` that assumes `fa` with `getT()`/`useT()`; check RTL/LTR layout of each page (logical CSS only); API problem codes map to i18n keys in both languages; fill missing `en.json` keys; add a test that fails when a key is missing in `en.json` or `fa.json`.
Done when: `rg "t\('" apps/web/src` shows no call without the resolved locale; key-parity test passes; e2e smoke of shell, settings, inbox, boards, content in `en` and `fa`.
Evidence: 2026-12-08 no `t` imported from `@lavin/i18n` in `apps/web/src` (ESLint `no-restricted-imports` now fails on it); all 77 files with `t('` calls bind it via `getT()`/`useT()`/`translator(locale)`/a `t: Translate` parameter; `pnpm --filter @lavin/i18n test` 18/18 incl. `bundles.test.ts` (same keys, non-empty, same `{placeholders}`, no Persian in en.json; fails when a key is removed from en.json — checked); `playwright test e2e/locale-pages.e2e.ts` 2/2 (en 41.5 s, fa 22.2 s: home, settings list + detail, inbox, boards list + board, brands, briefs, ideas, assets — `lang`/`dir`, `<h1>` in the language, no Persian interface text in en, axe 0); regression e2e at-11, inbox, at-06, brand, idea, locale 12/12; `pnpm lint` (+ depcruise 0 violations), `pnpm typecheck` 23/23, web 63 + ui 10 unit tests, prettier clean.

### T-344 · Translation editor for admins
Status: done · Size: M · Mode: single · Depends: T-342, T-015
Read: ADMIN-CONFIG-AUDIT.md; `packages/i18n/src/messages.ts`; `modules/settings` (versions, audit pattern)
Do: table `conf.translation_override` (tenant_id, locale, key, text, version, updated_by, updated_at) by migration. API (permission `admin.settings.change`, no RBAC change): `GET /admin/translations?locale&q` (key, default text from the bundle, override), `PUT /admin/translations/{locale}/{key}` (If-Match; plain text; the `{placeholders}` must equal the default's; length limit), `DELETE` = back to default; audit + `i18n.translations.changed.v1` in the same transaction. `t()` reads bundle + tenant overrides (cache per tenant, invalidated by the event). Web `/admin/translations`: search by key or text, fa and en side by side, edit, revert.
Done when: integration: fa override of a nav label (e.g. "خانه" → "صفحه اصلی") appears on the next page load without restart or deploy; placeholder mismatch 422; user without permission 403; other tenant unchanged; revert restores the default.
Evidence: 2026-12-08 — `vitest run src/translations.integration.test.ts` 6/6 (nav.home "خانه"→"صفحه اصلی" on the next GET /translations/fa with a warm cache; 422 PLACEHOLDER_MISMATCH missing/extra; viewer 403 on list/PUT/DELETE; other tenant {} and 412 on a foreign version; DELETE → default, stale If-Match 412; event clears a second process cache); `playwright test translations` 1/1 (edit on /admin/translations → nav shows "صفحه اصلی" after reload, revert → "خانه", axe clean); `@lavin/i18n` test 2 files/24; `pnpm lint` + web/api typecheck green; `openapi:diff` 0 problems; api unit 287. Full api integration run: failures only from Docker address-pool exhaustion/Ollama (knowledge-ingest, slice, workflow-definitions); the AI + meeting files pass alone (5 files/25). Local DB migrated to 0045.

### T-345 · Identity settings: LDAP/AD, OTP policy, scheduled sync
Status: todo · Size: M · Mode: single · Depends: T-013, T-015
Read: ADMIN-CONFIG-AUDIT.md; `infra/keycloak/realm/lavin.yaml` (LDAP component); `packages/http` Keycloak admin adapter; `apps/api/src/org-cli.ts`
Do: settings `identity.ldap` (url ldap/ldaps, bind DN, users/groups DN, enabled) + secret `identity.ldap_bind_password`, `identity.admin_otp`, `identity.sync_interval`; test action = LDAP bind + search; apply = Keycloak admin API (adapter) updates the LDAP component and OTP flow; realm-as-code stops owning those fields (decision line in DECISIONS.md). Worker job runs the AD sync on the interval. Admin page `/admin/identity`.
Done when: integration with the test AD (`stack:up:ad`): wrong bind password → test fails, nothing applied; correct one → Keycloak component updated, sync job imports users; `stack:up` does not overwrite the UI values.
Evidence:

### T-346 · Users and role bindings admin
Status: todo · Size: M · Mode: single · Depends: T-011, T-013
Read: ADMIN-CONFIG-AUDIT.md; `packages/authz` (bindings, `AUTHZ_CHANGED_EVENT`); permission matrix `iam.*`
Do: API `GET /admin/users` (search, paging; `iam.user.read`), `GET/PUT /admin/users/{id}/roles` (role + scope; `iam.role.manage`; audit + `authz.changed.v1`); user search used as the picker for CTI extensions and setting history names. Web `/admin/users`. Granting super/security/system admin also grants the Keycloak role (OTP switch).
Done when: integration allow/deny/cross-tenant for each route; role change visible on the next request (cache generation); e2e assign a role from the page.
Evidence:

### T-347 · AD group mapping, local accounts, session revoke
Status: todo · Size: M · Mode: single · Depends: T-346, T-345
Read: `auth.group_role_mapping` (migration 0004); Keycloak admin adapter
Do: CRUD of AD group → role mapping (`iam.group.map`); local account create/disable/reset-password link via Keycloak admin API (`iam.user.create|disable`); revoke sessions (`iam.session.revoke`); all audited. Pages under `/admin/users`.
Done when: integration with test AD: mapped group grants the role after sync; disabled user's token refused after revoke; deny tests per permission.
Evidence:

### T-348 · Organization structure and work calendars
Status: todo · Size: M · Mode: single · Depends: T-121, T-346
Read: `modules/orgs`, `modules/support/sla.ts`; migrations 0004, 0011
Do: API + page `/admin/organization`: business units, teams, members (user picker), work calendar (tz, week start, hours, official holidays switch, lunar holidays list) with versions; `org.week_start` read by the Jalali calendar UI; events for consumers that cache org data.
Done when: SLA due time changes after a calendar edit (integration); member change reflected in scope filters; deny tests.
Evidence:

### T-349 · Object storage and antivirus endpoints in settings
Status: todo · Size: S · Mode: single · Depends: T-117
Read: `packages/files/src/config.ts`; `packages/settings/src/files.ts`
Do: settings `files.storage` (endpoint, public URL, bucket; secret key as secret_ref) and `files.antivirus_endpoint` (host, port), permission `admin.integrations.manage`, test actions (bucket write/read/delete; clamd PING); readers use the setting and fall back to `.env` only when unset.
Done when: integration: change endpoint → test fails on a wrong one and the old one stays active; upload works after switching to a second SeaweedFS.
Evidence:

### T-350 · Channel, AI and meeting endpoints in settings
Status: todo · Size: M · Mode: single · Depends: T-203, T-205, T-302, T-124
Read: `apps/api/src/config.ts`, `apps/worker/src/config.ts`, `services/ai-gateway/src/main.ts`
Do: settings for Bot API base URLs (Bale/Telegram/Rubika), public webhook base, AI gateway URL, Ollama/vLLM URLs, Jitsi URL + app id + app secret (secret_ref); `admin.integrations.manage`; test actions; SSRF guard on admin-entered URLs except an explicit internal allowlist; readers re-read on `setting.changed`, `.env` only as first-boot default.
Done when: integration per group: bad URL refused by test, good URL used without restart (or flagged "restart required" where a process cannot reload).
Evidence:

### T-351 · System status page, operations settings and secrets list
Status: todo · Size: M · Mode: single · Depends: T-018, T-349, T-350
Read: `packages/observability`; `modules/settings` (`requiresRestart`, `/admin/secrets`)
Do: `/admin/system`: health and version of API, worker, gateways and engines; settings saved but waiting for a restart; `ops.log_level` and telemetry endpoint actually applied (log level live, telemetry on restart); `ops.public_base_url` used for links and webhooks with a warning when it differs from `LAVIN_WEB_URL`; list of named secrets (name, fingerprint, rotated at) with write-only rotate (`admin.secrets.rotate`).
Done when: integration: log level change takes effect without restart; secret rotate never returns the value; status page shows a stopped worker as down.
Evidence:

### T-352 · Translatable admin-defined labels
Status: todo · Size: M · Mode: single · Depends: T-344
Read: `packages/settings/src/pipelines.ts`, `task-forms.ts`, `canned-replies.ts`; notify templates
Do: labels in pipelines, task forms, canned replies and notification templates become `{fa, en}` (fa required); schema migration of stored setting values by a new version (no data dropped); forms show both languages; UI shows the user's locale with fa fallback.
Done when: unit tests of the schemas; existing values still load; e2e: English user sees English stage names.
Evidence:

### T-353 · Install-time `.env` generator
Status: todo · Size: S · Mode: single · Depends: T-005
Read: `env.example`; ADMIN-CONFIG-AUDIT.md §Bootstrap tier
Do: `pnpm setup:env --host <name>` writes `.env` with random secrets for the bootstrap tier, the KEK file and hostnames; refuses to overwrite an existing `.env`; prints no secret. Install doc `docs/ops/INSTALL.md` (Persian and English) says the admin never edits files after this step.
Done when: fresh clone → `setup:env` → `stack:up` → `db:migrate && authz:seed && org:install` works; second run refuses.
Evidence:

### T-400 · EXPAND F5: EVAL (E15), Hardening/Backup/Load/Release (E18)
Status: todo · Depends: F4 done · same format. Must cover AT-09, 10, 12, 15, 16, 19.

### T-500 · EXPAND F6: P1/P2 expansion (E19)
Status: todo · Depends: F5 done and owner approval.
