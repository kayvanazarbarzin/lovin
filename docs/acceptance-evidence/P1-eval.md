# P1-eval — AI evaluation: production samples, quality drift, token usage

**Date:** 2026-12-12 · **Tasks:** T-524, T-525 · **Release:** `v1.1.0-rc.4` · **Result:** PASS

**CI:** tag run [48992849430](https://github.com/kayvanazarbarzin/lovin/actions/runs/48992849430) on `6d0ac79` (full suite: lint, typecheck, unit, every integration package, browser). 4 test files of this area ran on the tag. Attempt 1 failed only on a timing limit in `packages/i18n` (Jalali round trip, 5.1 s against the 5 s default; outside these areas; the limit is 30 s since 0d2129c); unit results below are from the re-run (attempt 2, all 17 jobs green).

**Feature flags (tenant settings, default off):** `feature.eval.production` (T-524, T-525).

How this file was made: "Done when" and "Local evidence" are quoted from `docs/agent/TASKS.md`; "On the tag" is parsed from the tag run log (`gh run view --log`). The owner accepts the area by signing off on the release.

## T-524 · Production sample evaluation (EVL-008)

**Status:** done

**Done when:** integration: the sample rate holds within tolerance over 1 000 seeded traces; stored samples contain none of the PII in the redaction fixture; a scheduled run scores samples per cohort; access follows `eval.run.view`.

**Local evidence (TASKS.md):** 2026-12-12 — `eval-production.integration` 4/4 (1 000 seeded traces with kept exchanges: telegram rule rate 0.2 → sample count within ±40 of 160 with a seeded draw, app rule daily_max 30 → exactly 30, every exchange deleted; no sample holds any value of the PII fixture (phones in Latin/Persian/+98, national id, card, email, IBAN, account number); one scheduled `fixture` run of the production suite judged by the runner, `GET /eval/production/cohorts` per channel with judged = samples and a mean score; analyst in the suite's unit sees the same, analyst of another unit none, viewer 403, other tenant 404 FEATURE_DISABLED; no second run before `run_every_hours`); gateway `production.integration` 2/2 (context → purpose/channel/team on the trace; exchange kept only with the flag on and only for calls with context); unit `production-sampling.test` 3/3; regression eval-run/suite/labels/report, knowledge-gate, responder, assist integration 32/32 (a first parallel run had one transient failure, the rerun was green); `pnpm lint`, `pnpm typecheck`, `openapi:diff` 0 problems.

**On the tag (CI):**

- `src/eval-production.integration.test.ts` — 4/4 passed (integration · api 3/3)
- `src/production.integration.test.ts` — 2/2 passed (integration · ai-gateway)

## T-525 · Quality drift and token usage dashboard (EVL-008)

**Status:** done

**Done when:** integration: seeded scores below the threshold fire one alert, which resolves when scores recover; token totals equal the sum of the traces; e2e dashboard axe 0.

**Local evidence (TASKS.md):** 2026-12-12 `eval-drift.integration.test.ts` 2/2 (20 telegram samples, 10 moved to the baseline window, recent scored 0.5 → drift items exactly [telegram/ai.reply current 0.5×10, baseline 1×10, drop 0.5, drifting]; `/ai/usage` sums equal the trace sums; analyst usage 403, viewer drift 403; real Prometheus + Alertmanager: LavinEvalQualityDrift fired once for channel telegram, resolved after scores recovered); e2e `eval-quality` 1/1 axe 0; unit settings 51, i18n 23, api eval/ai 68, web 12; `pnpm obs:rules:test` SUCCESS; lint + typecheck 27/27 green; `openapi:diff` 0 problems.

**On the tag (CI):**

- `e2e/eval-quality.e2e.ts` — 1/1 passed (integration · browser)
- `src/eval-drift.integration.test.ts` — 2/2 passed (integration · api 2/3)
