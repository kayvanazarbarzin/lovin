# P1-marketing — Marketing: spend, attribution, A/B tests, SEO, nurture, AI suggestions

**Date:** 2026-12-12 · **Tasks:** T-505, T-506, T-510, T-511, T-512, T-513, T-514, T-515, T-527 · **Release:** `v1.1.0-rc.4` · **Result:** PASS

**CI:** tag run [48992849430](https://github.com/kayvanazarbarzin/lovin/actions/runs/48992849430) on `6d0ac79` (full suite: lint, typecheck, unit, every integration package, browser). 22 test files of this area ran on the tag. Attempt 1 failed only on a timing limit in `packages/i18n` (Jalali round trip, 5.1 s against the 5 s default; outside these areas; the limit is 30 s since 0d2129c); unit results below are from the re-run (attempt 2, all 17 jobs green).

**Feature flags (tenant settings, default off):** `feature.marketing.ads`, `feature.marketing.attribution`, `feature.marketing.experiments`, `feature.marketing.seo`, `feature.marketing.nurture`, `feature.ai.suggestions` (T-527, added 2026-12-12).

How this file was made: "Done when" and "Local evidence" are quoted from `docs/agent/TASKS.md`; "On the tag" is parsed from the tag run log (`gh run view --log`). The owner accepts the area by signing off on the release.

## T-505 · Ad spend sources and data-quality labels (MKT-008)

**Status:** done

**Done when:** integration: each template imports with provenance and a re-import of the same file changes nothing; CAC / CPL / ROAS equal a hand-computed fixture; a figure with one `estimated` row is labelled `estimated`; access follows `marketing.analytics.view` and `analytics.financial.view`; e2e axe 0.

**Local evidence (TASKS.md):** 2026-12-12 — migration 0079 (`mktg.ad_account`, `ad_set`, `ad_metric`; ADR-008 amendment 1), flag `feature.marketing.ads`; `/marketing/ad-platforms`, `/marketing/ad-accounts` (+ `/import` text/csv ≤ 1 MiB, all-or-nothing 422 `INVALID_ROWS`), `/marketing/ad-sets`, `PUT /marketing/ad-sets/{id}/figures/{day}`, `GET /reports/marketing/ads?model=first_touch|last_touch`; web `/marketing/ads`. Integration `marketing-ads.integration.test.ts` 5/5 (5 platform templates import with source `csv:<platform>` + import id, re-import → `changed: 0` and identical rows; unknown ad set / other currency → 422 nothing saved; per channel CPL/CAC/ROAS equal the hand-computed fixture, total with one estimated row → `estimated`; analyst sees no spend figures, other unit sees only its campaign, creator 403); `roi` + `marketing` integration 12/12; e2e `marketing-ads.e2e.ts` 1/1 (import with Persian digits, «برآوردی» label, model switch, axe 0 twice); unit: API 25 files / 497 + 1 skipped, web 34 files / 155, i18n 23, settings 51; `db:test-migrations` 10/10; `openapi:diff` 324/327, 0 problems; `lint:deps` clean (1523 modules); ESLint, Prettier, typecheck (api, web) clean.

**On the tag (CI):**

- `e2e/marketing-ads.e2e.ts` — 1/1 passed (integration · browser)
- `src/marketing-ads.integration.test.ts` — 5/5 passed (integration · api 2/3)

## T-506 · Attribution models (MKT-008, SALE-010)

**Status:** done

**Done when:** integration: seeded journeys give the hand-computed credit for every model; each deal's credits sum to its amount for every model; touches outside the lookback window get no credit; e2e model switch axe 0.

**Local evidence (TASKS.md):** 2026-12-12 — migration 0080 (`mktg.attribution_credit`, `attribution_refresh`; ADR-008 amendment 2), flag `feature.marketing.attribution`, setting `marketing.attribution`; `GET /reports/marketing/attribution`, `POST /reports/marketing/attribution/refresh`, ROI `model` adds linear|time_decay|position_based; worker loop `attribution-refresh` (hourly); web `/marketing/roi` (new) and the campaign page's attribution section. Integration `marketing-attribution.integration.test.ts` 6/6 (flag off → 404 also for multi-touch ROI; seeded journeys through a lead merge and a touchpoint broadcast give the hand-computed credits for all 5 models; every deal's credits sum to its amount (15 deal×model sums); touches 40 days before (lookback 30) and after the win get nothing; win dated by the audited move; report per campaign/channel + unattributed; ROI time_decay from credits; analyst sees no revenue, other unit only its campaign); `roi` + `marketing` + `marketing-ads` integration 17/17; worker integration 4/4 (job list); e2e `marketing-attribution.e2e.ts` 1/1 (ROI model switch, recompute, campaign page position-based 2,000,000 per channel, axe 0 ×3); unit: API 26 files / 503 + 1 skipped (new `attribution.test.ts` 3, ROI multi-touch 1), web 35 files / 157, i18n 23, settings 51; `db:test-migrations` 10/10; `openapi:diff` 326/329, 0 problems; `lint:deps` clean (1541 modules); ESLint, Prettier, typecheck (api, web, worker) clean.

**On the tag (CI):**

- `e2e/marketing-attribution.e2e.ts` — 1/1 passed (integration · browser)
- `src/marketing-attribution.integration.test.ts` — 6/6 passed (integration · api 3/3)
- `src/modules/marketing/attribution.test.ts` — 3/3 passed (lint · typecheck · unit tests)

## T-510 · A/B experiments: model, assignment and stopping rule (MKT-009)

**Status:** done

**Done when:** integration: 10 000 simulated ids split within ±2 % of the configured ratio and an id always gets the same variant; seeded counts give the expected winner and the expected no-winner; no final result is shown before the sample size is reached; the public routes stay rate-limited.

**Local evidence (TASKS.md):** 2026-12-12 — migration 0082 (`mktg.experiment`, `experiment_variant`, `experiment_exposure`; ADR-008 amendment 3), flag `feature.marketing.experiments`; `modules/marketing/experiment*.ts`: `GET|POST /campaigns/{id}/experiments`, `GET /experiments/{id}`, `POST /experiments/{id}/start|stop`, public `GET /public/marketing/experiments/{id}/variant`, `visitor` on the public form, link and submission routes; events `marketing.experiment.created|started|stopped.v1`; worker loop `experiment-stop` (hourly, `marketing-loops.ts` now also runs `attribution-refresh`). Integration `marketing-experiment.integration.test.ts` 6/6 with a real Corteza (flag off → 404; 10 000 ids split 30/70 within ±2 %, same visitor → same variant, link click converts; seeded 1000/100 vs 1000/150 → no result while an arm is under 1000, then winner b locked (later views serve b, stop → 409); 1000/100 vs 1000/105 → no winner; 15 days past a 14-day maximum → no winner by the sweep; a form submission converts its visitor once; the variant route answers 429 within 65 calls); `lead-form` + `marketing` integration 11/11; worker integration 4/4 (job list); unit: API 28 files / 517 + 1 skipped (new `experiment-stats.test.ts` 4: Φ, Φ⁻¹, hand-computed z 3.381 / p 0.0007 / CI 0.0211–0.0789, winner/baseline/none, Bonferroni); `db:test-migrations` 10/10; `openapi:diff` 334/337, 0 problems; `lint:deps` clean (1566 modules); ESLint, Prettier, typecheck (api, worker) clean.

**On the tag (CI):**

- `src/marketing-experiment.integration.test.ts` — 6/6 passed (integration · api 1/3)
- `src/modules/marketing/experiment-stats.test.ts` — 4/4 passed (lint · typecheck · unit tests)

## T-511 · A/B experiment pages (MKT-009)

**Status:** done

**Done when:** e2e: create an experiment on a touchpoint, send traffic through the public route, the stopping rule shows the winner, axe 0; a user without `marketing.campaign.edit` gets 403 on start.

**Local evidence (TASKS.md):** 2026-12-12 — campaign page section «آزمایش‌های A/B» (`ExperimentsPanel.tsx`, `ExperimentCard.tsx`, `experiment-model.ts`, actions `experiment-actions.ts`): create (target, touchpoint/form, baseline and challenger texts, baseline share, minimum sample, maximum days, significance), start, stop; live exposures/conversions/rates with «هنوز معنادار نیست» until every arm has its sample; final result with winner, reason and each variant's difference with its confidence interval; Persian i18n keys `experiment.*`. e2e `marketing-experiments.e2e.ts` 1/1 (create on a website touchpoint, start, 40 visitors through `/public/marketing/experiments/{id}/variant` with challenger clicks via `/public/marketing/links/{code}`, page shows «برنده: …» and the interval, axe 0 ×2; analyst token from Keycloak → 403 on `POST /experiments/{id}/start`); `marketing-attribution.e2e.ts` re-run 1/1 (same page); unit: web 37 files / 162 (new `experiment-model.test.ts` 3), i18n 23; ESLint, Prettier, typecheck (web) clean.

**On the tag (CI):**

- `e2e/marketing-attribution.e2e.ts` — 1/1 passed (integration · browser)
- `e2e/marketing-experiments.e2e.ts` — 1/1 passed (integration · browser)
- `src/features/marketing/experiment-model.test.ts` — 3/3 passed (lint · typecheck · unit tests)

## T-512 · SEO audit of published pages (MKT-010)

**Status:** done

**Done when:** integration: seeded pages with known faults → the report lists exactly those faults; a fixed page clears on re-run; drafts and private pages are never audited; e2e report page axe 0.

**Local evidence (TASKS.md):** 2026-12-12 — migration 0083, flag `feature.marketing.seo`; `modules/marketing/seo*.ts` (`pageFacts`, rules, `GET|POST /marketing/seo/audit`, consumer `seo-audit`), public form answer `seo`; web `/f/[code]` emits description, canonical, hreflang, JSON-LD; web `/marketing/seo` report with Persian fix hints and re-run. Integration `marketing-seo.integration.test.ts` 5/5 (seeded faults → exactly: good page none; faulty page link_broken / description_short / image_alt_missing; form-only page description_missing / title_short / page_orphan; closed form, cancelled campaign and unapproved draft text never audited; approving a fixed version + the change event clears the page; analyst 403 on re-run, other unit sees nothing); `lead-form` integration 6/6 (public answer now has `seo`), `marketing` + `marketing-experiment` green; worker integration 4/4 (job list + `seo-audit`); unit `seo-audit.test.ts` 4; e2e `marketing-seo.e2e.ts` 1/1 (canonical/hreflang/JSON-LD on `/f/{code}`, audit run, findings shown, axe 0); semgrep p/owasp-top-ten on `apps/web/src/app/f` clean; unit: API 29 files / 523 + 1 skipped, worker 22, web 162; `db:test-migrations` 10/10; `openapi:diff` 336/339, 0 problems; `lint:deps` clean (1584 modules); ESLint, Prettier, typecheck (api, web, worker) clean.

**On the tag (CI):**

- `e2e/marketing-seo.e2e.ts` — 1/1 passed (integration · browser)
- `src/marketing-seo.integration.test.ts` — 5/5 passed (integration · api 1/3)
- `src/modules/marketing/seo-audit.test.ts` — 4/4 passed (lint · typecheck · unit tests)

## T-513 · Sitemap, canonical and keyword mapping (MKT-010)

**Status:** done

**Done when:** integration: the sitemap validates against the sitemap XSD and lists only published public pages; unpublishing removes the URL; the duplicate-keyword case warns; e2e axe 0.

**Local evidence (TASKS.md):** 2026-12-12 — migration 0084; `seo-sitemap.ts`, `seo-keywords.ts`, `seo-keyword-routes.ts` (`GET /marketing/seo/keywords`, `PUT /marketing/seo/pages/{id}/keywords`, public `GET /public/marketing/sitemap.xml`); web `/sitemap.xml` relay, keyword editor with overlap warnings and link ideas on `/marketing/seo`; canonical emitted since T-512. Integration `marketing-sitemap.integration.test.ts` 4/4 (sitemap valid against the sitemap XSD by the JDK validator, which refuses a relative loc; lists exactly the 3 public pages, not the closed form or the cancelled campaign's; closing a form drops its URL; 3 URLs at limit 2 → index valid against the index XSD, page 2 valid, page 3 null; one keyword on two pages warns on both, 'ارسال رايگان' normalized and suggested from the page naming it; analyst 403 on PUT, other unit sees nothing); `marketing-seo` + `lead-form` integration green (15 total); e2e `marketing-seo.e2e.ts` 1/1 (now also two pages given the same keyword → two overlap warnings, `/sitemap.xml` lists both pages, axe 0 ×2); unit: API 29 files / 526 + 1 skipped, web 162; `db:test-migrations` 10/10; `openapi:diff` 339/342, 0 problems; `lint:deps` clean (1591 modules); ESLint, Prettier, typecheck (api, web) clean.

**On the tag (CI):**

- `e2e/marketing-seo.e2e.ts` — 1/1 passed (integration · browser)
- `src/marketing-sitemap.integration.test.ts` — 4/4 passed (integration · api 1/3)

## T-514 · Nurture programs: model, enrollment and runner (MKT-011)

**Status:** done

**Done when:** integration: a contact walks wait → send → branch → exit with one send per step, also when the worker is killed and restarted mid-program; an unsubscribe stops further sends; a contact without consent for the channel is skipped and logged.

**Local evidence (TASKS.md):** 2026-12-12 — migration 0085, flag `feature.marketing.nurture`; `modules/marketing/nurture*.ts` (steps schema, programs/service/routes `/marketing/nurture-programs…`, runner + context + signals, consumer `nurture-enroll`), `contactWonSince` in crm, `?nurture=` on the link route and the web `/l/` relay, worker loop `nurture-runner`. Integration `marketing-nurture.integration.test.ts` 3/3: contact 801 walks wait → send → branch (clicked) → exit with exactly one send although the worker died inside the send (afterSend throw → rollback, 0 sends) and a second owner held a lease (nothing ran until it expired); 802 gets one send, unsubscribes, the next send step logs opted_out and exits unsubscribed with no further send; 803 without consent is skipped (no_consent logged twice) and completes; enrolled/step_sent/exited events written; a `deal.won.v1` enrols its contact. `marketing` + `lead-form` + `marketing-experiment` + `broadcast` integration 19/19; worker integration 4/4 (job list + nurture-enroll, nurture-runner); unit: API 30 files / 534 + 1 skipped (new `nurture-steps.test.ts` 2), web 162; `db:test-migrations` 10/10; `openapi:diff` 345/348, 0 problems; `lint:deps` clean (1601 modules); ESLint, Prettier, typecheck (api, worker, web) clean.

**On the tag (CI):**

- `src/marketing-nurture.integration.test.ts` — 3/3 passed (integration · api 1/3)
- `src/modules/marketing/nurture-steps.test.ts` — 2/2 passed (lint · typecheck · unit tests)

## T-515 · Nurture caps, preferences and editor (MKT-011)

**Status:** done

**Done when:** integration: a contact in three programs never gets more than the cap within the window; a message due in quiet hours waits for the window; editing a program leaves running enrolments unchanged; e2e editor axe 0.

**Local evidence (TASKS.md):** 2026-12-12 — migration 0086; setting `marketing.quiet_hours`; `nurture-gates.ts` (preferred channel, quiet hours, program hourly limit, shared cap under the tenant lock, topics), audience statement counts broadcasts + nurture per channel, versions route; web `/marketing/nurture` + `/marketing/nurture/[id]` editor. Integration `marketing-nurture-limits.integration.test.ts` 4/4 (contact in three one-send programs gets 2 = the cap, the third waits and still waits 2 h later; quiet window ±60 min around now holds the send until its end and sends a minute after; publishing v2 leaves the running enrolment sending 'نسخهٔ یک' while a new enrolment sends 'نسخهٔ دو'; bale preferred over email, topic 'tech' vs consent topics ['sports'] → topic_opt_out); `marketing-nurture` 3/3, `broadcast` + `segment` green (14 total); e2e `marketing-nurture.e2e.ts` 1/1 (create with wait + send, open, add exit, publish → version ۲, axe 0 ×2); unit: API 30 files / 535 + 1 skipped, web 164 (new `nurture-model.test.ts` 2); `db:test-migrations` 10/10; `openapi:diff` 346/349, 0 problems; `lint:deps` clean (1615 modules); ESLint, Prettier, typecheck (api, web, worker) clean.

**On the tag (CI):**

- `e2e/marketing-nurture.e2e.ts` — 1/1 passed (integration · browser)
- `src/features/marketing/nurture-model.test.ts` — 2/2 passed (lint · typecheck · unit tests)
- `src/marketing-nurture-limits.integration.test.ts` — 4/4 passed (integration · api 2/3)

## T-527 · AI suggestions for campaigns and brand (AI-009)

**Status:** done

**Done when:** integration with the real local model: a suggestion is stored as a draft with provenance; accept creates the campaign steps, reject leaves nothing; publishing without approval is refused; an eval suite exists for the prompt.

**Local evidence (TASKS.md):** 2026-12-12 `campaign-suggest.integration.test.ts` 5/5 on the real gateway + Ollama qwen2.5:7b/bge-m3 (195 s; rerun with the final parser together with `content-ai.integration.test.ts` 9/9, 251 s): suggestion stored as draft with provenance (prompt key/version, model, trace with the prompt version, Brand Core version), no touchpoints/drafts; reject → nothing created, accept afterwards 409 SUGGESTION_DECIDED; accept → one touchpoint per step (channel, start + day, segment) with an AI draft each; submitting such a draft for review → 409 AI_VERSION_NOT_ACCEPTED (nothing publishes without a person); viewer 403, other unit 404; brand voice → draft core version 2 with `ai`, author approve → 409 SECOND_APPROVER_REQUIRED, approved core unchanged; golden sets `docs/eval/marketing-campaign-plan.csv` (4) and `content-brand-voice.csv` (2) import as EVAL suites. Unit: suggestions.test 4/4, api content/marketing/ai modules 131 passed (prompt-registry integration 3/3 with hook timeout); api typecheck + eslint clean; `openapi:diff` 0 problems. Follow-up 2026-12-12 (found while writing the T-535 evidence): the five routes (campaign suggestion create/list/accept/reject, brand voice) sit behind `feature.ai.suggestions` (off by default; T-500 rule, PRD §4) and OpenAPI marks them `x-feature`; the assist test stack now loads the setting definitions and reads flags. `vitest run campaign-suggest.integration` 5/5 on the real local model (flag off → 404 `FEATURE_DISABLED`, then on); `content-ai`, `eval-judge`, `eval-target` integration 13/13 on the same stack; settings unit 51; `openapi:diff` 0 problems (5 operations with `x-feature`); typecheck api/settings, ESLint, Prettier clean.

**On the tag (CI):**

- `src/campaign-suggest.integration.test.ts` — 5/5 passed (integration · api 3/3)
- `src/content-ai.integration.test.ts` — 4/4 passed (integration · api 3/3)
