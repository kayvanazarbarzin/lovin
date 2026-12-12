# P1-crm-web — CRM web pages (P0 screens finished in F6)

**Date:** 2026-12-12 · **Tasks:** T-539, T-540, T-541, T-542 · **Release:** `v1.1.0-rc.4` · **Result:** PASS

**CI:** tag run [48992849430](https://github.com/kayvanazarbarzin/lovin/actions/runs/48992849430) on `6d0ac79` (full suite: lint, typecheck, unit, every integration package, browser). 11 test files of this area ran on the tag. Attempt 1 failed only on a timing limit in `packages/i18n` (Jalali round trip, 5.1 s against the 5 s default; outside these areas; the limit is 30 s since 0d2129c); unit results below are from the re-run (attempt 2, all 17 jobs green).

**Feature flags (tenant settings, default off):** none — these are P0 screens (SALE-001…SALE-008) finished in F6.

How this file was made: "Done when" and "Local evidence" are quoted from `docs/agent/TASKS.md`; "On the tag" is parsed from the tag run log (`gh run view --log`). The owner accepts the area by signing off on the release.

## T-539 · CRM web: accounts and contacts (SALE-003 P0 UI gap)

**Status:** done

**Done when:** e2e: create an account and a contact, edit with a stale version → conflict message, the detail timeline shows items from ≥ 3 sources; a sales agent sees only their team's records and gets the forbidden page on another team's record; axe 0 on list, detail and form.

**Local evidence (TASKS.md):** 2026-12-11 `pnpm --filter @lavin/web exec playwright test crm.e2e.ts` → 3 passed (2.4 m, real Keycloak + Corteza 2024.9.10): a sales manager creates an account (Arabic letters normalised) and from it a contact (phone typed in Persian digits → +989121234567), the contact's 360 view shows call, case, deal and task; a save on a page opened before another tab saved shows «این رکورد را کس دیگری … تغییر داده است»; a sales agent of team B sees only their own account and gets the forbidden page on team A's account and contact; axe 0 on list, form, detail and forbidden pages. API filters (owner 2026-12-11): `vitest run src/timeline.integration.test.ts` 5/5 (`account_id` lists one account's contacts, `owner_id` filters, `/accounts?account_id` → 400). Unit: web 121, api 444 (+1 skipped), i18n 21 passed; `pnpm openapi:diff` 288/291, 0 problems; eslint + `pnpm lint:deps` clean; web/api typecheck clean.

**On the tag (CI):**

- `e2e/crm.e2e.ts` — 3/3 passed (integration · browser)
- `src/timeline.integration.test.ts` — 5/5 passed (integration · api 1/3)

## T-540 · CRM web: leads (SALE-001, SALE-002, SALE-004 P0 UI gap)

**Status:** done

**Done when:** e2e: a manual lead with a phone typed in Persian digits matches an existing lead and shows the duplicate warning; override changes the shown score and is audited; a sales agent cannot merge (403 page); axe 0.

**Local evidence (TASKS.md):** 2026-12-12 — `playwright test crm-leads.e2e.ts` 3/3 on real Keycloak + Corteza (second lead with phone `۰۹۱۲ ۱۲۳ ۴۵۶۷` shows the duplicate warning linking the first, 95%; merge page → merge → history → rollback; score reasons from the active rules; override ۷۵ shown and audited `score_override: 75, score_override_reason: sales_review`; assign to the agent; status change; the agent sees the lead and gets the forbidden page on the merge page; axe 0 on list, detail, merge and forbidden pages); `vitest run src/lead-page.integration.test.ts` 3/3 (score reasons, merge history incl. rollback and 404 + audit out of scope, assignees and 403 for the agent); unit web 130 (incl. `lead-model.test.ts`, navigation), api 447 (+1 skipped), i18n 23; `pnpm openapi:diff` 291/294, 0 problems; ESLint, Prettier, typecheck clean.

**On the tag (CI):**

- `e2e/crm-leads.e2e.ts` — 3/3 passed (integration · browser)
- `src/features/crm/lead-model.test.ts` — 5/5 passed (lint · typecheck · unit tests)
- `src/lead-page.integration.test.ts` — 3/3 passed (integration · api 3/3)

## T-541 · CRM web: deal kanban and deal detail (SALE-005, SALE-006 P0 UI gap)

**Status:** done

**Done when:** e2e: a legal move succeeds, an illegal jump shows the guard reason and the card stays; a deal on an older pipeline version keeps its moves; keyboard move works; axe 0.

**Local evidence (TASKS.md):** 2026-12-12 e2e `apps/web/e2e/crm-deals.e2e.ts` 3/3 (2.9 m; real Keycloak + Corteza + projector): a drag two stages ahead shows «این انتقال در پایپ‌لاین مجاز نیست…» and the card stays on «جدید», a legal drag moves it; after v2 drops «واجد شرایط» the v1-pinned deal still shows there and moves to «پیشنهاد» by keyboard through its menu (note dialog on 409 `note_required`); a v2 deal is not offered the dropped stage, is lost with a reason that its page shows, and its title is edited there; axe 0 on board, form, dialog, detail. API integration `deal-edit.integration.test.ts` 3/3 (pipeline list, PATCH edit/clear/412/400, hidden contact 422, other team 404 + audit). Unit: web 29 files/136, api 449 + 1 skipped, i18n 23. `pnpm typecheck` 26/26, `eslint .` clean, `lint:deps` clean, `openapi:diff` 293/296 0 problems.

**On the tag (CI):**

- `e2e/crm-deals.e2e.ts` — 3/3 passed (integration · browser)
- `src/deal-edit.integration.test.ts` — 3/3 passed (integration · api 2/3)

## T-542 · CRM web: quotes and contracts (SALE-008 P0 UI gap)

**Status:** done

**Done when:** e2e: create a quote, it waits for approval, after approval the PDF opens and the link can be sent; a revised quote needs a new approval; axe 0.

**Local evidence (TASKS.md):** 2026-12-12 e2e `apps/web/e2e/crm-documents.e2e.ts` 4/4 (2.9 m; real Keycloak + Corteza + Flowable quote process/discount rule, document worker in-process, PDF printed by Chromium): an agent makes a 12 % quote from the deal page and it shows «در انتظار تأیید مدیر»; the manager approves, the PDF opens, the link is issued and the customer page `/d/{token}` opens (state «مشتری آن را دید»); a revision (15 %) needs a new approval, history shows v1 «جایگزین‌شده با نسخهٔ جدید» and the old link says it is no longer valid; after the new approval the customer accepts and the deal page shows «مشتری پذیرفت»; axe 0 on deal, form, document and customer pages. API integration `sales-reads.integration.test.ts` 2/2 (deal list newest first, outsider 403, other team 404 + audit; history; PDF 409 before rendering then 200 `application/pdf`, unknown version 404); worker `sales-delivery.integration.test.ts` 4/4 (new: a viewed link answers 410 once its version is superseded and its run cancelled); `security-sweep.integration.test.ts` 1/1. Unit: web 30 files/142, api 452 + 1 skipped, i18n 23. Typecheck clean, `eslint` clean, `lint:deps` clean, `openapi:diff` 296/299 0 problems.

**On the tag (CI):**

- `e2e/crm-documents.e2e.ts` — 4/4 passed (integration · browser)
- `src/sales-delivery.integration.test.ts` — 4/4 passed (integration · worker)
- `src/sales-reads.integration.test.ts` — 2/2 passed (integration · api 2/3)
- `src/security-sweep.integration.test.ts` — 1/1 passed (integration · api 3/3)
