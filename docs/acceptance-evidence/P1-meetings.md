# P1-meetings — Meetings: moderators, guest lobby, length limits (no recording)

**Date:** 2026-12-12 · **Tasks:** T-526 · **Release:** `v1.1.0-rc.4` · **Result:** PASS

**CI:** tag run [48992849430](https://github.com/kayvanazarbarzin/lovin/actions/runs/48992849430) on `6d0ac79` (full suite: lint, typecheck, unit, every integration package, browser). 4 test files of this area ran on the tag. Attempt 1 failed only on a timing limit in `packages/i18n` (Jalali round trip, 5.1 s against the 5 s default; outside these areas; the limit is 30 s since 0d2129c); unit results below are from the re-run (attempt 2, all 17 jobs green).

**Feature flags (tenant settings, default off):** `feature.meetings.room_policy` (added 2026-12-12; off keeps the T-124 meetings).

How this file was made: "Done when" and "Local evidence" are quoted from `docs/agent/TASKS.md`; "On the tag" is parsed from the tag run log (`gh run view --log`). The owner accepts the area by signing off on the release.

## T-526 · Advanced meetings: lobby, moderators, room policy, recording (E17 P1)

**Status:** done

**Done when:** integration: a guest's JWT has no moderator claim and the organiser's has; a user without `meeting.room.record` cannot start recording; recordings expire by retention; e2e meeting settings axe 0.

**Local evidence (TASKS.md):** owner 2026-12-12: recording stays off for now (no Jibri); the recording checks of `Done when` moved to T-543. 2026-12-12 — `meeting.integration.test.ts` 6/6 on real Corteza + PostgreSQL (T-124 four still green; T-526: organiser and the invitee created with `moderator: true` get `context.user.moderator: true` / `affiliation: owner`, another invitee and the invited customer `moderator: false` / `member`, the customer's token `lobby: true`; a customer invitee with `moderator` → 400; a 3 h customer meeting → 422 `MEETING_TOO_LONG` under the 120-minute default, the same internal meeting → 201 without lobby; after `meet.max_minutes_customer` 240 and `meet.guest_lobby` false → 201, no `lobby` claim); e2e `meeting-settings.e2e.ts` 1/1 (overview lists the three Persian-labelled settings; lobby unchecked and customer limit set with Persian digits ۹۰ → active versions in history and DB; axe 0 on overview and both forms); prosody `stable-11031` started with the compose env renders `token_affiliation`, `token_lobby_ondemand`, `persistent_lobby` and loads with no module error; security sweep 1/1; settings unit 51/51; `pnpm openapi:diff` 0 problems; ESLint + typecheck (api, settings, web) clean. Follow-up 2026-12-12 (found while writing the T-535 evidence): the room policy sits behind `feature.meetings.room_policy` (off by default; T-500 rule, PRD §4). Flag off → chosen moderators are stored as false, no guest lobby, no length cap (T-124 behaviour). `vitest run meeting.integration admin-settings.integration feature-flags.integration` 13/13 (meeting 7/7 with the new flag-off case; moderators checked by user, since invitees of one meeting share created_at); settings unit 51; typecheck api/settings, ESLint clean.

**On the tag (CI):**

- `e2e/meeting-settings.e2e.ts` — 1/1 passed (integration · browser)
- `src/admin-settings.integration.test.ts` — 2/2 passed (integration · api 3/3)
- `src/feature-flags.integration.test.ts` — 4/4 passed (integration · api 2/3)
- `src/meeting.integration.test.ts` — 7/7 passed (integration · api 3/3)
