# P1-cti — Call center: skill queues, callbacks, survey, supervisor monitor

**Date:** 2026-12-12 · **Tasks:** T-520, T-521 · **Release:** `v1.1.0-rc.4` · **Result:** PASS

**CI:** tag run [48992849430](https://github.com/kayvanazarbarzin/lovin/actions/runs/48992849430) on `6d0ac79` (full suite: lint, typecheck, unit, every integration package, browser). 7 test files of this area ran on the tag. Attempt 1 failed only on a timing limit in `packages/i18n` (Jalali round trip, 5.1 s against the 5 s default; outside these areas; the limit is 30 s since 0d2129c); unit results below are from the re-run (attempt 2, all 17 jobs green).

**Feature flags (tenant settings, default off):** `feature.cti.queues` (T-520), `feature.cti.monitor` (T-521).

How this file was made: "Done when" and "Local evidence" are quoted from `docs/agent/TASKS.md`; "On the tag" is parsed from the tag run log (`gh run view --log`). The owner accepts the area by signing off on the release.

## T-520 · Skill-based queues, callbacks and scheduled calls (CTI-007)

**Status:** done

**Done when:** integration with the test PBX: an agent with the skill gets the call before one without; an abandoned call creates exactly one callback task; a scheduled dial fires within 60 s of its time and never twice; a driver without the capability answers `PBX_CAPABILITY_MISSING`.

**Local evidence (TASKS.md):** 2026-12-12 — `apps/api` `cti-queues.integration.test.ts` 4/4 on the Asterisk 20 test PBX (queue `support`, ringall, static member 102 penalty 10) with two CTI runtimes: admin sets queue skill + agent 101 skill level 5 → gateway syncs member 101 penalty 0 via AMI QueueAdd; an abandoning SIPp caller (CANCEL after 7 s) rang only extension 101 (call legs = [101], phone 102 0 INVITEs); follow-up run twice → exactly 1 callback task, due = call end + 60 min; supervisor GET /cti/queues sees observed member 101, agent → 403, non-admin PUT → 403; scheduled dial (+4 s) sent once, dialed within 60 s of its time, phone 101 +1 INVITE and no second ring with two gateways; a driver without queue member control → queue `failed` / `PBX_CAPABILITY_MISSING`. Regression: gateway `dial`/`reference`/`cti` integration 11/11, API `cti.integration` 4/4, `call-follow-up.integration` 4/4, `feature-flags.integration` 4/4; unit settings 51, api 547, gateway 12; `pnpm lint` + `pnpm typecheck` green; `pnpm openapi:diff` 354/357, 0 problems; `pnpm db:test-migrations` 10/10. No web page yet: queue status lands on the T-521 supervisor page.

**On the tag (CI):**

- `src/call-follow-up.integration.test.ts` — 4/4 passed (integration · api 1/3)
- `src/cti-queues.integration.test.ts` — 4/4 passed (integration · api 3/3)
- `src/cti.integration.test.ts` — 4/4 passed (integration · api 3/3)
- `src/cti.integration.test.ts` — 5/5 passed (integration · cti-gateway)
- `src/feature-flags.integration.test.ts` — 4/4 passed (integration · api 2/3)

## T-521 · Post-call survey and supervisor monitor (CTI-007)

**Status:** done

**Done when:** integration: a survey answer is stored once on the call and the case; a supervisor with the permission starts listen on a team call; without it, or on another team's call → 403; every monitor start writes audit; e2e supervisor page axe 0.

**Local evidence (TASKS.md):** 2026-12-12 — `cti-monitor.integration` 2/2 (SIPp caller presses 4 in the survey IVR → `call.call.csat`=4 and the linked case's CSAT once, a second answer ignored; supervisor with tenant role `call_monitor` (`cti.supervise.monitor`, team) → 202 listen on a team call, `call.monitor_request` sent by the gateway's ChanSpy originate, audit `cti.supervise.monitor` with mode, agent notified; no permission → 403, other team's call → audited 403); e2e `cti-supervisor` 1/1 (queues + team call, listen request recorded, axe 0 twice); regression api `cti-queues`/`cti`/`call-follow-up` 12/12, gateway `cti`/`dial`/`reference` 11/11; unit settings 51, api 549, gateway 12, web 173, i18n 23; `pnpm lint`, `pnpm typecheck`, `db:test-migrations` 10/10, `openapi:diff` 0 problems.

**On the tag (CI):**

- `e2e/cti-supervisor.e2e.ts` — 1/1 passed (integration · browser)
- `src/cti-monitor.integration.test.ts` — 2/2 passed (integration · api 1/3)
