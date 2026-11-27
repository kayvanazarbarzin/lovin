# PoC T-021: BPMN designer (A vs B) and Flowable event bridge

**Date:** 2026-11-27 · **Task:** T-021 · **Refs:** ADR-002 §1, §5, §6 · **Recommendation:** **Option A (Lavin designer on React Flow + bpmn-moddle).** Option B (Apache KIE standalone editors) is rejected: its output does not run on Flowable unchanged.

The task is marked `Mode: swarm`. The Ruflo swarm MCP server failed to connect in this session, so the work ran single-agent.

## What was built

| Part | Where |
|---|---|
| Flowable 7.2.0 REST engine + **outbox listener** (Java, ~120 lines). It writes `bpm.task.created/assigned/completed.v1`, `bpm.process.completed.v1` and `bpm.timer.fired.v1` to `lavin_outbox` through the engine's own JDBC connection, so in the same transaction. It is compiled against the engine's JARs in a multi-stage build; no Maven download | `infra/compose/flowable/`, compose profile `bpm` |
| Relay `lavin_outbox` → Lavin `evnt.outbox`: the original event id is kept and rows are marked relayed after insert (at-least-once, no duplicates) | `services/workflow-facade/src/relay.ts` |
| Flowable REST client (deploy, start, tasks, complete) | `services/workflow-facade/src/flowable.ts` |
| Designer model + BPMN 2.0 export with DI (start, user task with candidate groups, exclusive gateway with conditions and default, timer boundary, end) | `packages/bpmn` |
| Designer UI: React Flow canvas, palette, properties panel, live validation, export | `apps/web/src/features/bpm`, route `/admin/bpm/designer` |

## Comparison

| Criterion | A: Lavin designer (React Flow + bpmn-moddle) | B: Apache KIE standalone BPMN editor |
|---|---|---|
| **Flowable compatibility** (unchanged XML) | **Deploys and runs.** It created the user task, the PT2S timer fired and opened the escalation task, and the gateway routed on `${approved}` | **Fails.** `sample.bpmn` is refused at deploy by BPMN XSD validation (`ioSpecification` without `inputSet`/`outputSet`). `hiring.bpmn` deploys, but start fails: script tasks use jBPM's `http://www.java.com/java` dialect. The output also has 82 `drools:` extension elements that Flowable ignores |
| **RTL / Persian** | Panels and labels follow the page direction and i18n (`fa.json`). Persian node names survive export, deploy and the task list. The canvas stays left-to-right, the BPMN convention, so diagrams exchange cleanly | GWT/PatternFly editor in an iframe. No Persian UI bundle found; its 13.7 MB script contains one `rtl` token and one `fa-IR` string, from a locale list |
| **Bundle size** | Designer route **102 kB** gzip (250 kB first load incl. shared Next/React), measured with `next build` | `dist/bpmn/index.js` **13.7 MB** (3.27 MB gzip); the package is 30 MB unpacked |
| **License** | React Flow MIT, bpmn-moddle MIT (allowlist); no watermark | Apache-2.0 (allowlist) |
| **Effort / control** | We own the subset and its validation; new element types need code | Full BPMN palette, but its semantics (jBPM) differ from Flowable's |

## Evidence

- `services/workflow-facade/src/bpm.integration.test.ts`: 5/5 on Flowable 7.2 and PostgreSQL 16 in Testcontainers.
  1. Option A deploys and creates the `review` user task, which has a Persian name. Completing it with `approved=true` ends the process, and the relay delivers exactly `task.created → task.completed → process.completed` to `evnt.outbox`. A second relay pass delivers 0.
  2. The non-interrupting `PT2S` SLA timer fires and creates the `escalate` task. Events: `task.created → timer.fired → task.created`.
  3. **The listener is part of the engine transaction.** With `lavin_outbox` renamed away, `start` fails and no process instance exists.
  4. KIE `sample.bpmn` is refused at deploy (XSD).
  5. KIE `hiring.bpmn` deploys, but its start fails (scripting engine).
- `packages/bpmn`: 3/3 unit tests. Validation names every problem, and the export parses back with bpmn-moddle with 0 warnings and 14 elements plus 14 DI shapes and edges.
- `apps/web`: 9/9 unit tests, including the designer mapping round trip. `next build` passes.

The KIE fixtures are unmodified files from apache/incubator-kie-tools (Apache-2.0), kept in `services/workflow-facade/fixtures/kie/`.

## Follow-ups (F2, BPM epic)

- T-113 implemented Draft → Validate → Simulate → Approval request → Deploy for the supported BPMN subset, with audit and rollback by redeployment. The designer saves drafts and submits them through the BFF. A separate authorized user approves through the workflow API.
- Column→outcome mapping (`lavin:columnOutcome`) for the kanban transition rule (ADR-002 §4), and an external worker for service tasks (ADR-002 §7).
- Relay as a long-running worker in `apps/worker`, plus the task projection into `task.task` from these events.
- DMN decision-table editor (dmn-moddle), in MVP scope per ADR-002 — done in T-114 (`/admin/bpm/decisions`).
