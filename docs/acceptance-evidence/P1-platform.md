# P1-platform — Platform: feature flags, media and speech ADR, worker concurrency

**Date:** 2026-12-12 · **Tasks:** T-501, T-502, T-529 · **Release:** `v1.1.0-rc.4` · **Result:** PASS

**CI:** tag run [48992849430](https://github.com/kayvanazarbarzin/lovin/actions/runs/48992849430) on `6d0ac79` (full suite: lint, typecheck, unit, every integration package, browser). 4 test files of this area ran on the tag. Attempt 1 failed only on a timing limit in `packages/i18n` (Jalali round trip, 5.1 s against the 5 s default; outside these areas; the limit is 30 s since 0d2129c); unit results below are from the re-run (attempt 2, all 17 jobs green).

**Feature flags (tenant settings, default off):** none — T-501 is the flag mechanism itself; T-529 adds the ops setting `ops.worker_concurrency`; T-502 is a decision record.

How this file was made: "Done when" and "Local evidence" are quoted from `docs/agent/TASKS.md`; "On the tag" is parsed from the tag run log (`gh run view --log`). The owner accepts the area by signing off on the release.

## T-501 · Feature flags for P1/P2 features (E04.F4, PRD §4, KPI-06)

**Status:** done

**Done when:** integration: a route behind a flag answers 404 `FEATURE_DISABLED` until the tenant's flag is turned on through the settings API, then 200; another tenant still gets 404; turning it off restores 404; the change shows in the version history, audit and outbox (`setting.changed.v1`); a public route with a flag fails at startup; an unauthenticated call gets 401 first; the existing admin-settings suite stays green. The form e2e comes with the first real flag (T-503). KPI-REPORT note 2 names `feature.*` settings as the rollout flags.

**Local evidence (TASKS.md):** 2026-12-11 — `featureFlag()` + `isFeatureEnabled()` in `@lavin/settings`; `config.feature` on routes, guard in `apps/api/src/app.ts` (404 `FEATURE_DISABLED` after authentication, before the permission check; reader wired in `server.ts`; without a reader every flagged route stays off); a public route naming a flag throws at startup; OpenAPI emits `x-feature` and `openapi:diff` compares it (contract note in `docs/api/openapi.yaml`). `vitest run feature-flags.integration admin-settings.integration` 6/6 (flag off → 404, on through `PUT /admin/settings/feature.test.sample` → 200, sales agent → 403, other tenant → 404, off again → 404; history 2 versions, 2 `setting.changed.v1` events, 2 audit rows; unauthenticated → 401; public + flag → startup error); unit api 443 (+1 openapi-diff case) and settings 49 green; typecheck api/settings clean; `pnpm lint` clean; `pnpm openapi:diff` 0 problems. No flag is registered yet (each F6 task adds its own; the form e2e comes with T-503). KPI-REPORT note 2 updated. CI run 48859720938 on e689955 green (17 jobs) after an E2E-04 timing fix in `test-support/release.ts`.

**On the tag (CI):**

- `src/admin-settings.integration.test.ts` — 2/2 passed (integration · api 3/3)
- `src/feature-flags.integration.test.ts` — 4/4 passed (integration · api 2/3)

## T-502 · ADR-010: speech and media processing (STT, FFmpeg worker, sandbox)

**Status:** done

**Done when:** ADR-010 Accepted by the owner (date in the ADR); LICENSE-DECISION rows added; one DECISIONS line.

**Local evidence (TASKS.md):** 2026-12-12 — `docs/architecture/ADR-010-speech-media-processing.md` (Status Accepted, owner decisions 2026-12-11 recorded in the ADR); `docs/compliance/LICENSE-DECISION.md` §3 rows FFmpeg (LGPL build, program only), faster-whisper/CTranslate2, Whisper large-v3; DECISIONS line T-502.

**On the tag (CI):**

- No test file is named in this task (a document or a decision): see the local evidence.

## T-529 · Worker concurrency setting and deployment controller ADR (KPI-06, E04.F5)

**Status:** done

**Done when:** integration: a concurrency change alters parallel jobs on the next loop and is audited; ADR status set by the owner; KPI-REPORT note 2 updated.

**Local evidence (TASKS.md):** 2026-12-12 — owner decision 2026-12-12: ADR-011 **Rejected** (no deployment controller; E04.F5 closed as out of scope; host changes stay with the operator's runbooks). Done parts: setting `ops.worker_concurrency` {render 1–8, export 1–4} (global, `admin.deploy.request`); `startLoop` option `parallel` read before every busy round; `worker-concurrency.integration.test.ts` 1/1 (widths 1 → admin PUT export 3 → next rounds run 3 side by side → back to 1; agent PUT 403; two `admin.settings.change` audit rows and two history versions); worker unit 22/22, `content-render.integration` 3/3, settings unit 51/51; ESLint + typecheck (settings, worker, api) clean; KPI-REPORT note 2 updated.

**On the tag (CI):**

- `src/content-render.integration.test.ts` — 3/3 passed (integration · worker)
- `src/worker-concurrency.integration.test.ts` — 1/1 passed (integration · worker)
