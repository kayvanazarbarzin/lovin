# KPI report — PRD §1.3 (release candidate)

**Date:** 2026-12-10 · **Task:** T-420 · **Commit:** d443124 · **Result:** 8 of 9 KPIs met. KPI-06 is partly met: the operations settings in note 2 have no admin form.

Each row links to evidence from a run, not to a claim. CI runs every integration and browser suite on each push and on the release tag (`.github/workflows/ci.yml`, required check `ci-ok`).

CI run 48638026526 on d443124 passed all 17 jobs:

- 525 integration tests:
  - API: 377, in 3 shards
  - platform packages: 53
  - channel gateway: 37
  - worker: 24
  - CTI gateway: 14
  - CRM adapter: 10
  - AI gateway, on real Ollama: 10
- 53 browser tests.
- lint, typecheck, unit tests, the EVAL gate, the license gate with SBOM, the dependency audit, gitleaks and semgrep.

| KPI | Target (PRD §1.3) | Measured | Evidence | Status |
|---|---|---|---|---|
| KPI-01 Process coverage | 100 % of the §18 critical scenarios run inside the system, except a manual step the channel API requires | AT-01 … AT-20 all PASS | [AT-01](AT-01.md) … [AT-20](AT-20.md) | Met |
| KPI-02 Persian usability | 100 % of P0 pages RTL, Jalali dates, Persian input, no critical error in the target browsers | AT-11: RTL table, card, Jalali calendar, settings editor, printed PDF. axe found no serious or critical violation on any page the browser suites check (board, drafts, calendar, ideas, channels, analytics, AI and others). Persian input is normalized at the boundary (`packages/i18n`) | [AT-11](AT-11.md), [NFR-005](NFR-005.md), browser suites in CI | Met (Chromium; see note 1) |
| KPI-03 Event → task time | p95 < 5 s from a valid event to the task, under the defined load | p95 265 ms at 50 req/s with 200 users. Worker suite: p95 1354 ms over 100 tasks | [NFR-004](NFR-004.md), `worker.integration.test.ts` (2026-12-10) | Met |
| KPI-04 UI performance | Interactive read p95 < 500 ms in the test environment; Core Web Vitals within the §16 budget | Read p95 50 ms, write p95 137 ms. LCP, INP and CLS p75 within budget on every selected page | [NFR-004](NFR-004.md), [NFR-005](NFR-005.md) | Met |
| KPI-05 Event reliability | No accepted event lost; at-least-once delivery with idempotent consumers | Relay, worker and channel sender killed mid-batch: no loss and no duplicate side effect. Chaos run: everything waiting went out once, no dead letters | [AT-13](AT-13.md), [KPI-09](KPI-09.md) | Met |
| KPI-06 Configurability | 100 % of the P0 settings in §13 from the admin panel, without editing source | Every §13 row has a form with validation, history, approval and rollback (identity, channels, AI, BPM/CRM, files, backup, operations), except the gaps below. Bootstrap values stay in `.env`, written once by `pnpm setup:env` (T-340 decision) | `docs/agent/ADMIN-CONFIG-AUDIT.md`, settings suites | Partly met (note 2) |
| KPI-07 License independence | Zero P0 features that need a commercial licence or subscription | License gate passes: 590 packages (433 prod). Every engine is open source (ADR-001/002). External LLM APIs are optional and off by default | [AT-20](AT-20.md), `docs/compliance/LICENSE-DECISION.md` | Met |
| KPI-08 Audit | 100 % of sensitive actions record actor, time, entity, change and correlation ID | Audit writer with a hash chain and tamper detection; every sensitive route writes one row in the same transaction. Each AT that touches a sensitive action checks its row | `audit.integration.test.ts` (CI 2026-12-10, 3/3), [AT-01](AT-01.md), [AT-08](AT-08.md), [AT-18](AT-18.md) | Met |
| KPI-09 Channel resilience | One social network or the PBX failing does not stop other channels or processes | 38/38 checks: each outage is isolated, the other channel keeps sending, the API stays within NFR-004, and everything waiting goes out once after the restart | [KPI-09](KPI-09.md) | Met |

## Notes

1. **Target browsers.** The browser suites run on Chromium only (owner decision 2026-11-28). The layout uses logical CSS properties only, so no engine-specific RTL code exists. Firefox and Safari were not tested.
2. **KPI-06 gaps.** These operations items from §13 have no admin form:
   - TLS certificates and the reverse-proxy profile: the stack has no proxy of its own, and TLS ends at the operator's proxy.
   - Worker concurrency. *Update 2026-12-12 (T-529):* setting `ops.worker_concurrency` (content renders 1–8, report exports 1–4) in the admin settings editor, with history and audit; the worker reads it before every busy round, so a change applies without a restart. Media jobs stay one at a time (ADR-010 sandbox: one job per runner process) (`apps/worker/src/worker-concurrency.integration.test.ts`).
   - Rollout flags. *Update 2026-12-11 (T-501, after the release):* flags are now tenant settings `feature.*`, edited on the settings form with history, audit and approval. Each P1/P2 feature adds its own flag.
   - The allowlisted deployment controller with two-step approval. It is a new service and needs owner approval (DECISIONS 2026-12-08, T-340). *Update 2026-12-12 (T-529):* drafted as ADR-011; *owner decision 2026-12-12:* Rejected — not built, E04.F5 closed as out of scope; host changes stay with the operator's runbooks.

   The public base URL, log level, telemetry endpoint, SMTP (through the mail account), backup schedule, target and retention, and the health page all have forms.
3. **Channel providers.** The AT-03 and AT-04 runs use local stand-ins for the Bale and Rubika Bot APIs. A check against the real providers needs test bot tokens from the owner.
