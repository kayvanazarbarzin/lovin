# ADR-009 — EVAL service and `eval` schema

- Status: Accepted (owner approval 2026-12-10, T-401)
- Refs: ADR-004 §6–7, ADR-000 (eval-service), AGENTS.md §4–§5, PRD §12 EVL-001…009, AT-10, E2E-04, BPM-AI-CHANGE-01, permission matrix `eval.*`

## Context
Prompt, model and knowledge changes must pass a versioned golden set before they reach customers
(EVL-005, BPM-AI-CHANGE-01); runs are long LLM jobs that must pause, resume, cancel, stay in budget
and never run inside an HTTP request (EVL-004, AT-10). `aiml.prompt_version.eval_run_id` exists but
nothing fills it. `eval` is a reserved schema name; a new schema needs an ADR and the owner's approval.

## Decision
1. **Schema `eval`**, edited by API module `modules/eval` (suites, rubrics, runs, labels, gate) and
   by `services/eval-service` (run items and judgements only). Every table has `tenant_id`.
   - `suite` (key, owner, business unit, `version` row lock) → immutable `suite_version` → `test_case`
     (turns, expected behaviour, failure signals, must/must-not phrases, category, weight).
   - immutable `rubric_version` (judge weights, thresholds, critical checks, tolerance).
   - `run` (suite version, rubric version, target, budget, status, starter, totals) → `run_item`
     (case, status, lease, attempt, answer, sources, latency, tokens) → `judgement` (judge, score,
     verdict, reason, flags). `label` (human verdict, append-only). `baseline` (suite → run, approver).
2. **Runner = `services/eval-service`**, a separate process (ADR-000: heavy LLM load). Postgres is the
   work queue: an item is claimed with `FOR UPDATE SKIP LOCKED` and a lease, and its answer,
   judgements and `done` status are written in one transaction, so each item finishes once; an
   expired lease is redone (attempt counter, max 2). Pause/cancel/resume are run statuses checked
   before each claim; budget (tokens, items, wall time) is checked the same way. Outbox events
   `eval.run.changed.v1` reach NATS and wake idle runners; a slow poll is the fallback.
3. **Targets.** Adapters `fixture` (recorded answers; CI and offline), `local_chat` and
   `channel_stub`. `local_chat` calls an internal API route accepted only from client
   `lavin-eval-service` and only for a `running` run: it answers with the AI chat core as the run's
   starter (their access and retrieval scope) using the prompt version under test. No new role or
   service binding: the service gains nothing the starter does not have.
4. **Judges** (Expectation, Faithfulness, Brand Voice, Safety) call `services/ai-gateway` like every
   model call, under a new purpose `judge` in setting `ai.models` (default = the chat model; an
   admin may point it at a larger local model). Judge output is strict JSON; invalid output is
   `judge_error`, never a pass. A critical Safety failure fails the gate regardless of scores.
5. **Gate (fail-closed).** No auth, no permission, unknown run or missing baseline → refuse.
   Prompt activation needs a passing run for that exact prompt version (`eval_run_id` is filled);
   a model change in `ai.models` goes through BPM-AI-CHANGE-01 (staged release, monitor, rollback);
   knowledge: when tenant setting `eval.knowledge_gate` is on (default off — on CPU every upload
   would wait for a run), a new document version stays out of retrieval until the gate suite passes.
6. Permissions as in the matrix (`eval.suite.view|edit`, `eval.run.start|view|cancel`,
   `eval.rubric.manage`, `eval.release.approve` sensitive; approver ≠ author). Scope: tenant + the
   suite's business unit. Every change writes audit + an outbox event in its transaction.

## Alternatives considered
- Tables in `aiml`: mixes production traces with test data and their retention; a separate owner.
- Item state in NATS JetStream (ADR-004 §7 wording): pause/resume/partial retry become message
  juggling; rows with leases give exactly-once results with plain SQL.
- Runner inside `apps/worker`: one slow LLM run would delay outbox relays and channel jobs.

## Consequences
- + Golden sets, runs and labels are queryable with tenant scope; the gate is a SQL check.
- + CI and offline installs run the gate on `fixture` answers without a model.
- − Two writers in one schema (API module and eval-service), split by table as in `chnl`.
- − Runs on CPU are slow (≈ 3 s per answer plus 4 judges); budgets and small CI suites matter.

## Owner approval
Given 2026-12-10: schema `eval` and this design as written; the judge model is chosen by the system
admin in the AI models settings (purpose `judge`), default = the local chat model for now;
`eval.knowledge_gate` per tenant, off by default.

## Implementation note (T-524, 2026-12-12)
Production samples (EVL-008, flag `feature.eval.production`): a production call (the API sends the
channel and team as `context`) records its prompt key, channel and team on `aiml.response_trace`;
only while the flag is on, the gateway also keeps its last question and answer in
`aiml.trace_exchange`. The worker job (`runProductionEval`, API code) reads each kept row once,
samples it by `eval.production_sampling` (first matching rule: rate, daily maximum), stores the
sampled ones redacted (`maskPii` + long digit runs) in `eval.production_sample` and deletes every
row it read. A scheduled run reuses the runner unchanged: the production suite's owner adds a
`production` suite version (one case per sample, keyed by its id) and starts a `fixture` run with
the recorded answers, so judges, labels and the agreement report apply as for golden sets.

**Implementation note (T-525).** Drift compares the mean judged score per (channel, purpose) in the
last `window_days` with the `baseline_days` before it (`eval.quality_drift`; both windows need
`min_samples`). The worker exports only bounded-label gauges (`lavin.eval.quality_drop`,
`lavin.eval.drift_threshold`, `lavin.ai.tokens_24h`); the alert `LavinEvalQualityDrift` lives in
Prometheus with the other rules. Token usage per day/purpose/channel/team is read from
`aiml.response_trace` and needs a tenant-wide `ai.prompt.view` grant.

## Implementation note (T-523, 2026-12-13)
A fourth target adapter, `call_analysis`, evaluates the call analysis prompt (`cti.call_analysis`,
CTI-008 / AI-009): the API answers each golden case's last user turn (a redacted call transcript)
with that prompt version's labels rendered as text (`sentiment: …`, `complaint: yes|no`,
`summary: …`), so the usual checks and judges score it and `promptActivationGate` accepts its runs
like `local_chat`. The golden set of synthetic Persian calls, the recommended prompt body and its
rubric (Expectation judge, must-include/must-not-include on the labels, tolerance 0.5, 6 cases) are
`services/eval-service/golden/cti-call-analysis.json`; migration 0097 widens `eval.run.target`'s
adapter check. With the real local model the recommended version passes and a careless one falls
below the baseline (`call-analysis-eval.integration`).
