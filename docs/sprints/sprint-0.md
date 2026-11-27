# Sprint 0 report: platform foundation and PoC gates

**Date:** 2026-11-27 · **Scope:** T-001 … T-026 (`docs/agent/TASKS.md`) · **Branch:** `main` (local commits; not pushed since T-012, so CI evidence for later tasks is still pending).

## 1. Done

| Area | Tasks | Evidence |
|---|---|---|
| Repo, monorepo, CI, compose, migrations, events | T-001 … T-007 | `TASKS.md` evidence lines; CI workflow `.github/workflows/ci.yml` |
| Identity: Keycloak realm, AD, break-glass, BFF | T-008, T-013, T-009 (part) | `docs/acceptance-evidence/AT-02.md`; AT-17 test; `apps/web` auth test (back-channel logout < 60 s) |
| API, authz, audit, settings and secrets | T-010 … T-012, T-014, T-015 | AT-01, AT-08 (`docs/acceptance-evidence/`), AT-14 at settings level; audit hash chain verified |
| Persian design system | T-016 (part) | `packages/i18n` (Jalali⇄UTC incl. Tehran DST), `packages/ui` |
| PoC Corteza | T-020 | `docs/poc/corteza.md`: **GO** with 5 conditions (100k leads, all 4 measured gates pass) |
| PoC BPMN designer + Flowable | T-021 | `docs/poc/bpmn-designer.md`: **option A** (own designer); KIE output does not run on Flowable |
| PoC Bale | T-022 (part) | `docs/poc/bale.md`: AT-03 pass; real-service check pending a token |
| PoC Asterisk AMI | T-023 | `docs/poc/asterisk.md`: AT-05 pass; network drops leave no duplicates |
| PoC local LLM | T-024 | `docs/poc/llm.md`: CPU default `qwen2.5:7b`, fast tier `phi4-mini`, embeddings `bge-m3` |
| Vertical slice E2E-02 | T-025 | `docs/acceptance-evidence/E2E-02.md`: **AT-06 and AT-07 pass** |
| Customer BPMN process maps | T-026 (parallel session) | `docs/bpmn` |

**Acceptance tests passing:**
- AT-01, AT-03, AT-05, AT-06, AT-07, AT-08 and AT-17;
- AT-02 (identity part);
- AT-14 (settings level);
- AT-11, with markup only (not yet checked in a real browser).

## 2. Blocked (waiting for the owner)

| Item | Needed | Unblocks |
|---|---|---|
| Browser tests | Approve `@playwright/test` + `@axe-core/playwright` | T-016 AT-11 visual order + axe; T-009 login→page→logout + `document.cookie` check; then T-017 |
| Observability | Approve OpenTelemetry SDK + `obs` profile (collector, Prometheus, Jaeger, VictoriaLogs; Tempo/Loki are AGPL) | T-018 |
| Bale real check | `BALE_TEST_BOT_TOKEN` (+ chat id, public webhook URL) in `.env` | T-022 capability table |
| GPU benchmark | NVIDIA driver ≥ 550 on a GPU host (this laptop has 546) | ADR-004 profile M choice |
| `sale` schema migration | Owner approval (reserved schema) | Corteza projection tables (T-020 condition 3) |

## 3. Risks

- **Push and CI:** local commits since T-012 have not run in GitHub Actions. Integration suites need Docker: Keycloak + Samba, Corteza, Flowable, Asterisk and Ollama are heavy, and CI time will grow. CI should run the light suites plus a nightly job for the heavy ones.
- **Corteza:**
  - Change events are pulled, because workflow triggers can't be bound through the API.
  - Record updates replace the whole value set, so there are no concurrency guards yet (T-020 conditions 1–5).
- **Event relays are not yet long-running jobs.** The Flowable `lavin_outbox` relay and the Corteza projector are only called from tests and PoC code; `apps/worker` must run them in F2.
- **Network:** the Ollama registry is slow from this network (about 3 MB/s); Hugging Face GGUF works as a fallback. External SaaS (Bale) needs outbound access from production.
- **Polling cost:** the Corteza projector polls every 250 ms per entity, which is fine at 100k records; recheck at millions.
- **Samba test container** occasionally starts unhealthy (AT-17 passed on retry).

## 4. Deviations from the plan

| Planned | Actual | Why |
|---|---|---|
| AT-01 expects 403 (PRD §18) | 404 + audit | Backend rules: out-of-scope must not reveal that the record exists |
| Corteza webhook → outbox (ADR-001 §4) | Cursor pull every 250 ms, no loss on restart | Corteza 2024.9 workflow triggers store `stepID = 0` through the API |
| T-021 `Mode: swarm` | Single agent | Ruflo swarm MCP failed to connect |
| Secret fingerprint "last 4 + sha256" (0001 comment) | HMAC (KEK-derived, tenant-bound) | Shows no secret characters and cannot be brute-forced offline |
| E2E-02 severity via DMN | Fixed SLA in the BPMN (PT1M in test) | DMN editor/table is F2 scope |
| Screen pop over SSE to the extension | `GET /cti/calls/{id}` | Inbox/CTI push is F3 |
| Designer approval cycle (Draft→Validate→Approve→Deploy) | Export only; deploy through facade in tests | API deploy endpoint + approval belongs to the F2 BPM epic |

## 5. Next

1. Owner decisions in §2; push to GitHub and get CI green for T-013 … T-025.
2. **T-017** (app shell + admin settings UI) once T-009 and T-016 are unblocked.
3. **T-018** observability once approved.
4. **T-100**: expand F2 (CRM E07, BPM & Kanban E08, Support E09, Meetings E17) into T-tasks. Fold in the Corteza conditions, the relay worker, the DMN tables, the BPM deploy API with approval, and the `sale` migration.
