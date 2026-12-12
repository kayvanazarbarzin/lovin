# P1-content-media — Content and media: media worker, thumbnails, smart publishing

**Date:** 2026-12-12 · **Tasks:** T-516, T-519, T-528 · **Release:** `v1.1.0-rc.4` · **Result:** PASS

**CI:** tag run [48992849430](https://github.com/kayvanazarbarzin/lovin/actions/runs/48992849430) on `6d0ac79` (full suite: lint, typecheck, unit, every integration package, browser). 9 test files of this area ran on the tag. Attempt 1 failed only on a timing limit in `packages/i18n` (Jalali round trip, 5.1 s against the 5 s default; outside these areas; the limit is 30 s since 0d2129c); unit results below are from the re-run (attempt 2, all 17 jobs green).

**Feature flags (tenant settings, default off):** `feature.content.media` (T-516, T-519), `feature.content.smart_publish` (T-528).

How this file was made: "Done when" and "Local evidence" are quoted from `docs/agent/TASKS.md`; "On the tag" is parsed from the tag run log (`gh run view --log`). The owner accepts the area by signing off on the release.

## T-516 · Media worker with FFmpeg: clips and frames (CNT-011, CNT-012)

**Status:** done

**Done when:** integration: a 60 s sample video gives two clips with the expected durations and aspect (checked with ffprobe); a job that tries network access fails; an oversized upload is refused before queueing; a killed job is retried once and then fails visibly.

**Local evidence (TASKS.md):** 2026-12-12 — `services/media-worker` (Dockerfile: FFmpeg 7.1 LGPL from pinned source, `-buildconf` shows --disable-gpl/--disable-network, protocols list has no http/tcp; runner `main.ts` + `run-job.ts`, argv builders `commands.ts` unit 3/3), compose service `media-worker` (profile `media`, network none, read-only, cap_drop ALL, limits; `docker compose config` valid), `pnpm stack:up:media`; migration 0087; content `media-jobs.ts`, `media-run.ts`, routes `POST|GET /assets/{id}/media-jobs`; worker loop `media-jobs` (MEDIA_JOBS_DIR). Integration `apps/worker/src/media-jobs.integration.test.ts` 4/4 with the real image run `--network none`: 60 s sample → two clips 10 s and 15 s (ffprobe), 9:16 at 360 px high, derived assets; an HLS playlist pointing at http fails (MEDIA_UNREADABLE) after 2 attempts; 600 MB input → 413 MEDIA_TOO_LARGE, no row; a job no runner answers is queued again once, then failed MEDIA_TIMEOUT (visible in GET). `asset` integration 6/6, worker integration 4/4, unit: API 30 files / 537 + 1 skipped, worker 22; `db:test-migrations` 10/10; `openapi:diff` 348/351, 0 problems; `lint:deps` clean (1625 modules); ESLint, Prettier, typecheck clean.

**On the tag (CI):**

- `src/media-jobs.integration.test.ts` — 5/5 passed (integration · worker)

## T-519 · Thumbnail and cover maker (CNT-012)

**Status:** done

**Done when:** integration: a cover renders at every target size with the expected dimensions; brand guard flags an off-palette colour; the render job runs in the sandbox with limits; e2e cover editor axe 0.

**Local evidence (TASKS.md):** 2026-12-12 — `apps/worker` `media-jobs.integration.test.ts` 5/5 with the real runner image (cover test: story 1080×1920, post 1080×1080, thumbnail 1280×720 PNG outputs checked by dimensions; title colour #ff00ff → palette `fail`, `result.brandguard` = fail, logo safe area pass; runner `ls /sys/class/net` = `lo` only, container network none, read-only, limits); `apps/api` `content-covers.integration.test.ts` 3/3 (creator 202 + off-palette flagged, analyst 403, other unit 404, nothing queued; audio background 422); unit `cover-guard.test.ts` 4/4, media-worker `commands.test.ts` 4/4, web `cover-model.test.ts` 4/4; e2e `content-covers.e2e.ts` 1/1 (real Keycloak, cover queued + palette reason shown, axe 0 before and after); `pnpm lint` + `pnpm typecheck` green; `pnpm openapi:diff` 349/352, 0 problems; `pnpm db:test-migrations` 10/10. Image generation models: not used (owner default manual + template).

**On the tag (CI):**

- `e2e/content-covers.e2e.ts` — 1/1 passed (integration · browser)
- `src/commands.test.ts` — 4/4 passed (lint · typecheck · unit tests)
- `src/content-covers.integration.test.ts` — 3/3 passed (integration · api 1/3)
- `src/features/content/cover-model.test.ts` — 4/4 passed (lint · typecheck · unit tests)
- `src/media-jobs.integration.test.ts` — 5/5 passed (integration · worker)
- `src/modules/content/cover-guard.test.ts` — 4/4 passed (lint · typecheck · unit tests)

## T-528 · Smart publishing: best-time suggestions (PRD §4 P1)

**Status:** done

**Done when:** integration: seeded metrics give the expected top slots; thin data returns the default with a "not enough data" reason; e2e scheduler hint axe 0.

**Local evidence (TASKS.md):** 2026-12-12 — `publish-slots.integration.test.ts` 4/4 (seeded Telegram metrics → Wednesday 08:00 Tehran first with rate/samples, taken hours skipped, another unit sees only its own slots, thin data → tenant defaults with `not_enough_data`, flag off → 404 `FEATURE_DISABLED`, analytics deny → 403); e2e `publish-hint.e2e.ts` 1/1 (calendar hint shows the best time with its evidence, Bale link → defaults with the "not enough data" note; axe 0 twice); unit: API `publish-slots.test` 3/3, web calendar 5/5, settings 51/51, i18n 23/23; `pnpm openapi:diff` 0 problems; ESLint + typecheck (api, web, settings) clean.

**On the tag (CI):**

- `e2e/publish-hint.e2e.ts` — 1/1 passed (integration · browser)
- `src/publish-slots.integration.test.ts` — 4/4 passed (integration · api 3/3)
