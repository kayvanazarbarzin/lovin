# P1-sales — Sales: quotas, forecast, cohorts, customer fields and groups

**Date:** 2026-12-12 · **Tasks:** T-503, T-504, T-507, T-536, T-537, T-538 · **Release:** `v1.1.0-rc.4` · **Result:** PASS

**CI:** tag run [48992849430](https://github.com/kayvanazarbarzin/lovin/actions/runs/48992849430) on `6d0ac79` (full suite: lint, typecheck, unit, every integration package, browser). 20 test files of this area ran on the tag. Attempt 1 failed only on a timing limit in `packages/i18n` (Jalali round trip, 5.1 s against the 5 s default; outside these areas; the limit is 30 s since 0d2129c); unit results below are from the re-run (attempt 2, all 17 jobs green).

**Feature flags (tenant settings, default off):** `feature.sales.forecast` (T-503, T-504, T-507). T-536…T-538 (customer fields and groups, added by the owner 2026-12-11) are core customer data without a flag: T-536 by explicit owner approval, T-537/T-538 act only once an admin defines groups or rules that use them.

How this file was made: "Done when" and "Local evidence" are quoted from `docs/agent/TASKS.md`; "On the tag" is parsed from the tag run log (`gh run view --log`). The owner accepts the area by signing off on the release.

## T-503 · Sales quotas and territories (SALE-010)

**Status:** done

**Done when:** integration: CRUD with one allow, one deny and one cross-team case; an overlapping quota for the same owner and period is refused; a deal for an account in the Tehran group lands in the Tehran territory and moves when the account's province changes; audit + outbox per change; e2e quota page axe 0 with Jalali period labels.

**Local evidence (TASKS.md):** 2026-12-12 — `sales-quota.integration.test.ts` 6/6 on real Corteza (flag off → 404 `FEATURE_DISABLED`, on → 200; manager A creates/edits a team quota (Mehr 1405 = 2026-09-22T20:30Z…2026-10-22T20:30Z), stale If-Match 412; deny: sales agent 403 + denied audit; cross-team: manager B lists nothing, PATCH → 404 + denied audit, POST for team A → 403; user quota needs one of the user's teams (422 `QUOTA_TEAM`/`QUOTA_OWNER`); `quota-teams` lists only team A; Q3 over Mehr, Mehr again and a PATCH into Mehr → 409 `QUOTA_OVERLAP`, other owner same month 201, after deleting Mehr the move succeeds; a deal of a Tehran account is in the Tehran territory, not visible to manager B, and after the province changes to Isfahan (group consumer run) it is in the Isfahan territory only; territory rename by manager B (tenant-wide) 200; territory with a quota → 409 `TERRITORY_IN_USE`; 11 audit rows = 11 outbox events). e2e `sales-quotas.e2e.ts` 1/1 (territory from a group, team quota «مهر ۱۴۰۵», territory quota «فصل ۳ ۱۴۰۵», overlap and in-use refusals in words, axe 0). security sweep 1/1 (flags on; territory and quota seeded), rbac 3/3, authz matrix 10 + seed integration 11 (137 permissions, 547 grants), db migrations 10/10 (0077 on a fresh DB), customer-groups 6/6, api unit 476 + 1 skipped (incl. `quota-period.test.ts` 3), web unit 33 files/154 (incl. `quota-model.test.ts`), settings 51, i18n 23, `openapi:diff` 314/317 with 0 problems, `lint:deps` clean (1485 modules), ESLint + Prettier + typecheck (api, web) clean.

**On the tag (CI):**

- `e2e/sales-quotas.e2e.ts` — 1/1 passed (integration · browser)
- `src/features/sales/quota-model.test.ts` — 2/2 passed (lint · typecheck · unit tests)
- `src/modules/sales/quota-period.test.ts` — 3/3 passed (lint · typecheck · unit tests)
- `src/sales-quota.integration.test.ts` — 6/6 passed (integration · api 1/3)

## T-504 · Forecast and attainment (SALE-010)

**Status:** done

**Done when:** integration with seeded deals: weighted, commit and attainment equal a hand-computed fixture; team scope hides other teams' deals; the snapshot job run twice keeps one row per owner and week; flag off → 404; e2e report page axe 0.

**Local evidence (TASKS.md):** 2026-12-12 — `sales-forecast.integration.test.ts` 5/5 on real Corteza (fixture: team A weighted 850,000, commit 1,000,000, best case 2,000,000, pipeline 500,000, closed-won 3,000,000 of 6,000,000 = 50 %; group and territory rows; team B's won deal hidden from team A's manager and vice versa in the drilldown; agent 403 + denied audit; snapshot job twice → one row per owner and week; flag off → 404 on report and export; CSV row via the export job + audit filter); e2e `sales-forecast.e2e.ts` 1/1 (deal form with Jalali expected close + commit, forecast page and drilldown, axe 0); `crm-deals.e2e.ts` see below; unit: API 484 + 1 skipped (new `forecast.test.ts` 5), web 34 files / 157, i18n 23, worker 22; integration: export 7/7, deals + quota + rbac 14/14, security sweep 1/1, crm-adapter 20/20, `db:test-migrations` 10/10; `openapi:diff` 317/320, 0 problems; `lint:deps` clean (1502 modules); ESLint, Prettier, typecheck (api, web, worker) clean.

**On the tag (CI):**

- `e2e/crm-deals.e2e.ts` — 3/3 passed (integration · browser)
- `e2e/sales-forecast.e2e.ts` — 1/1 passed (integration · browser)
- `src/modules/sales/forecast.test.ts` — 5/5 passed (lint · typecheck · unit tests)
- `src/sales-forecast.integration.test.ts` — 5/5 passed (integration · api 1/3)

## T-507 · Cohorts and campaign revenue in sales reports (SALE-010)

**Status:** done

**Done when:** integration: cohort cells equal a hand-computed fixture; team scope applies; the export has the same numbers; e2e axe 0.

**Local evidence (TASKS.md):** 2026-12-12 — `modules/analytics/cohort*.ts` (`GET /reports/sales/cohorts`, `/reports/sales/cohorts/leads`, export `report = cohort`, migration 0081), dashboard `campaign_revenue` (`campaign-revenue.ts`, `attribution_model`); web `/analytics/cohorts` (filters month/team/territory, cell drilldown, CSV) and the dashboard section. Integration `sales-cohort.integration.test.ts` 5/5 (Mehr 4 leads / 3 won / 0.75 / 4,600,000 with cells 1·1,000,000 | 0 | 2·3,600,000 and Aban 1/1/2,500,000 as computed by hand, merged lead and audited win included; team A2 manager sees only its lead; team and territory filters; analyst sees no revenue; cell drilldown lists its 2 leads; CSV row equals the report, audit filter kept; dashboard credits 500,000 / 0.5 deal to the campaign only with the flag and money; flag off → 404 incl. export); `analytics` + `dashboard` + `export` + `sales-forecast` + `marketing-attribution` + `roi` integration green (47 + 5); e2e `sales-cohorts.e2e.ts` 1/1 (cohort row 50 % and 3,000,000, month drilldown, dashboard campaign revenue, axe 0 ×3); unit: API 27 files / 507 + 1 skipped (new `cohort.test.ts` 2), web 36 files / 159 (new `cohort-model.test.ts` 2), i18n 23; `db:test-migrations` 10/10; `openapi:diff` 328/331, 0 problems; `lint:deps` clean (1558 modules); ESLint, Prettier, typecheck (api, web, worker) clean.

**On the tag (CI):**

- `e2e/sales-cohorts.e2e.ts` — 1/1 passed (integration · browser)
- `src/features/analytics/cohort-model.test.ts` — 2/2 passed (lint · typecheck · unit tests)
- `src/modules/analytics/cohort.test.ts` — 2/2 passed (lint · typecheck · unit tests)
- `src/sales-cohort.integration.test.ts` — 5/5 passed (integration · api 3/3)

## T-536 · Customer profile: address and classification fields (SALE-010; owner 2026-12-11)

**Status:** done

**Done when:** integration: create and edit an account with every field through the API → Corteza → the projection carries them; an invalid postal code, unknown province or a type outside the tenant list → 422; Persian digits in the postal code are normalised; accounts without the new fields still read and edit; `pnpm openapi:diff` 0 problems; e2e account form with the new fields, axe 0.

**Local evidence (TASKS.md):** 2026-12-12 — `vitest run src/accounts.integration.test.ts src/timeline.integration.test.ts` 9/9 (every field through API → Corteza → projection, edits; Persian-digit postal code stored as `1314567890`; 422 `INVALID_POSTAL_CODE`/`INVALID_PROVINCE`/`UNKNOWN_CUSTOMER_TYPE`/`UNKNOWN_TIER`, `country: IRN` 400, DE→IR with a foreign province 422; stored tenant list decides; `/accounts/choices` 200 + outsider 403; account created before T-536 reads and edits); `playwright test crm.e2e.ts` 3/3 (account form with type/tier/industry/Tehran address, short postal code → message, list filters tier+province, axe 0 on list/form/detail); unit api 445 (+1 skipped), web 130, settings 51, i18n 23, crm-adapter 10; `pnpm openapi:diff` 289/292, 0 problems; typecheck web/api/settings/i18n/crm-adapter, ESLint, Prettier, `pnpm lint:deps` clean.

**On the tag (CI):**

- `e2e/crm.e2e.ts` — 3/3 passed (integration · browser)
- `src/accounts.integration.test.ts` — 4/4 passed (integration · api 2/3)
- `src/timeline.integration.test.ts` — 5/5 passed (integration · api 1/3)

## T-537 · Customer groups with manual and automatic membership (owner 2026-12-11)

**Status:** done

**Done when:** integration: a rule group (industry = X AND province = Tehran) holds exactly the matching accounts; changing an account's province moves it in or out within one consumer run; a manual include stays after a recompute and a manual exclude keeps an account out; the preview equals the membership after publish; one allow, one deny and one cross-team case; e2e group editor axe 0.

**Local evidence (TASKS.md):** 2026-12-12 `vitest run src/customer-groups.integration.test.ts` (api) → 6/6 on real Corteza 2024.9.10: a rule group (industry = فناوری AND province = tehran) holds exactly the matching projected accounts across two teams, its preview equals the membership once `membership_current`, `/accounts?group=` lists them; a province change moves an account out and back in one consumer run each (membership events `[true, false]`); a mixed group keeps a hand include and a hand exclude across a rule PATCH recompute, a rule group refuses an exclude (422); an outsider gets 403, a sales agent lists groups but cannot create (403), a cross-team account PUT is 404 + audit; the funnel counts 2 open deals without a group, 1 with `group=tehran_mixed`, 0 for an unknown group; delete with a stale If-Match → 412, then 204 and the key is reusable. `pnpm --filter @lavin/web exec playwright test crm-groups.e2e.ts` → 2 passed (2.4 m, real Keycloak + Corteza, projector + group consumer in-process): a sales manager builds a rule group (province = تهران), the preview shows «۲ حساب با این قاعده جور است.» and both names, the saved group's members fill in after the worker runs (Fars account absent), the account list's group filter shows only them; a manual group takes an account by hand («افزوده‌شده با دست») and gives it back; axe 0 on the list, editor and group pages. Unit: api 463 (+1 skipped) incl. `group-rules.test` 3, web 146 (31 files, incl. `group-model.test` 3 and the nav link), i18n 23, authz matrix 10/10 (135 permissions); security sweep 1/1; `pnpm openapi:diff` 304/307, 0 problems; eslint (api, web src+e2e, worker), `pnpm lint:deps` clean; api/web/worker typecheck clean.

**On the tag (CI):**

- `e2e/crm-groups.e2e.ts` — 2/2 passed (integration · browser)
- `src/customer-groups.integration.test.ts` — 6/6 passed (integration · api 3/3)

## T-538 · Customer groups in business rules (owner 2026-12-11)

**Status:** done

**Done when:** integration: the same discount needs approval for an account in group A and not in group B; a lead for an account in the Tehran group is assigned to the Tehran team; a case for a VIP-group account gets the shorter SLA; a deleted group in a rule is refused at publish; e2e rule editor axe 0.

**Local evidence (TASKS.md):** 2026-12-12 — `vitest run src/group-rules.integration.test.ts` 5/5 on real Corteza + Flowable 7.2: the same 15 % quote is `ready` for a deal of a `partners` account and waits in `review` for a plain account; assignment rules naming an unknown group → 422 `SETTING_TEST_FAILED`; rules `tehran → team B` published by a second admin: a lead for the Tehran account → team B with no owner, a lead for another account stays with its creator, an account the creator cannot see → 422 `UNKNOWN_ACCOUNT`, a deal for the Tehran account → team B; a decision table naming a missing group → 422 `UNKNOWN_GROUP` at validation and, after its group is deleted, at the second admin's approval; a high complaint from a VIP account's contact gets `PT2H`, others `PT4H`. e2e `crm-group-rules.e2e.ts` 3/3 (real Keycloak + Corteza): discount rows with a partners row (sample 18 % → direct for a partner, manager otherwise; the saved draft reloads with the group), a decision-table group column offering the tenant's groups, an assignment rule group → team → owner that passes its test and waits for the second admin; axe 0 on the three editors. Regression: `workflow-definitions` 6/6, 14 affected API integration files 66/66, worker `sales-delivery` 4/4, e2e `crm-documents` 4/4. Unit: api 463 (+1 skipped), web 32 files/152, bpmn 17, settings 51, i18n 23; `pnpm openapi:diff` 304/307, 0 problems; `lint:deps`, ESLint, Prettier, typecheck (api, web, worker, bpmn) clean. Owner 2026-12-12: `process_admin` gets `crm.group.view` (tenant, read-only) so its rule editors list the groups — matrix 542 cells (`packages/authz` unit 44, integration 14/14 with the seed counts brought to 135 permissions / 542 grants, which T-537 had left at 133 / 529); `group-rules`, `rbac`, `security-sweep` 9/9.

**On the tag (CI):**

- `e2e/crm-documents.e2e.ts` — 4/4 passed (integration · browser)
- `e2e/crm-group-rules.e2e.ts` — 3/3 passed (integration · browser)
- `src/group-rules.integration.test.ts` — 5/5 passed (integration · api 3/3)
