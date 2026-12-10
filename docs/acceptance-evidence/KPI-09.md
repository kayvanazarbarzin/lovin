# KPI-09 / NFR-011 — PBX and channel outages under traffic

**Date:** 2026-12-10 · **Task:** T-418 · **Result:** PASS — 38 of 38 checks. Each outage (PBX killed, Bale Bot API stopped, mail server stopped) turned its health `down` (0.5–41 s), fired `LavinProviderDown` (164–176 s) and mailed the operations contact; the other channel kept sending in 0.5 s; the API held NFR-004 (read p95 ≤ 35 ms, write p95 ≤ 84 ms, 0 failed of 13 892 requests during the outages); after each restart everything waiting went out once (31–55 s); the PBX resync closed the 3 open calls; no dead letters.

**Run:** `pnpm chaos:run` (`tools/acceptance/src/chaos-cli.ts`), about 26 minutes end to end including image builds. It writes `output/chaos/kpi-09-<start>.md` and `.json`; the project is removed afterwards (`--keep` leaves it up). The owner's `lavin` stack keeps running untouched.

## Stack and data

- Compose project `lavin-chaos` = the AT-12 offline files (`docker-compose.yml` + `docker-compose.offline.yml`: internal networks, no egress) + the test-only overlay `infra/compose/docker-compose.chaos.yml`; profiles core, crm, bpm, offline, obs, cti, mail, chaos. No published ports.
  - PostgreSQL 16, Valkey, NATS JetStream, SeaweedFS, Keycloak 26, Corteza, Flowable 7.2, the Lavin API and worker, as in NFR-004.
  - **PBX:** `asterisk-a` (the T-213 test PBX) with SIPp placing inbound calls; the **CTI gateway** (`services/cti-gateway`) logs in over AMI with a run-only secret.
  - **Bale:** `bot-api`, a stand-in for the Bale Bot API (`tools/acceptance/src/chaos-bot.ts`, from the API image) that accepts `getMe`/`sendMessage` and records every message it accepted. The real Bale API is an Internet service; offline it cannot be reached at all.
  - **Mail:** GreenMail (SMTP/IMAP) with the sender, the customer and the operations contact.
  - **Alerting as in T-412:** the worker exports `lavin.provider.up` over OTLP every 10 s → Collector → Prometheus (`LavinProviderDown`, `for: 2m`) → Alertmanager (`group_wait: 30s`) → the worker's `POST /alerts` (run-only bearer token) → mail to `ops.alert_contact` through the notification email account.
- Data: the T-415 load world through the real API (200 users, 360 leads, 120 Bale conversations, 60 content drafts on BPM-CONTENT-01), plus `tools/acceptance/src/chaos-seed.ts` as an admin would set it: the email account on GreenMail (also the notification account), the operations alert contact, the PBX connection to `asterisk-a`, and the `callcenter` board for missed and dropped calls.
- The driver (`tools/acceptance/src/chaos.ts`) runs in a container of the API image inside the project and asks the host only for the outage actions it prints (`CHAOS_DO`: stop, kill or start of `asterisk-a`, `bot-api` or `greenmail`; SIPp calls).

## Method

The T-415 request mix (CRM leads, board, inbox, dashboard, lead create, inbox reply, card transitions through Flowable) runs at **20 req/s** for the whole run: 30 s warm-up (not counted), a 120 s baseline, then the three outages one after another with 30 s between them. Each sample is assigned to the phase in which it was sent.

| Outage | How | During the outage | After the restart |
|---|---|---|---|
| PBX | `kill` of `asterisk-a` with 3 calls in progress (a graceful stop hangs the calls up and reports it first, so the resync would never be exercised) | Bale and email sends go out | the gateway reconnects; the calls open at the kill are ended `end_estimated`; 2 new calls are recorded and ended; no call event is written twice |
| Bot API (Bale) | `stop` of `bot-api`, then 5 Bale sends requested | email sends go out; the breaker defers the Bale sends | the 5 sends go out: the stand-in got each once, one `sent` receipt each |
| Mail server | `stop` of `greenmail`, then 5 email sends requested | Bale sends go out; the email sends wait | each mail arrives once in the customer's mailbox, one `sent` receipt each; the alert mail (it needs this mail server) arrives after the restart |

Limits per outage: health `down` ≤ 120 s (the channel health job runs once a minute); `LavinProviderDown` active in Alertmanager ≤ 360 s and mailed ≤ 420 s (export, scrape, `for: 2m`, `group_wait`); caught up ≤ 120 s after the restart; sends on the other channel < 5 s; API per phase within NFR-004 (read p95 < 500 ms, write p95 < 1000 ms) with ≤ 0.1 % failed. After the traffic: every Bale send of the run settled, the stand-in's total equals the Bale messages marked `sent`, no message with two `sent` receipts, and no dead letters on the channel senders or `cti-follow-up`.

## Result (run 3)

| Outage | Stopped | Health down | Alert fired | Alert mail | Recovery |
|---|---|---|---|---|---|
| PBX | `asterisk-a` | 0.5 s | 164.2 s | 195.1 s | 51.7 s |
| Bot API (Bale) | `bot-api` | 40.7 s | 176.3 s | 207.1 s | 55.1 s |
| Mail server | `greenmail` | 14.1 s | 175.4 s | 33.1 s | 31 s |

Health down, alert fired and alert mail count from the stop (the mail outage's alert mail from the restart: it needs the mail server); recovery from the restart until everything waiting was sent (PBX: connected again and the open calls resynced).

#### PBX (`asterisk-a` stopped)

| Check | Value | Result |
|---|---|---|
| CTI gateway connected | 0 s (limit 120 s) | PASS |
| 3 calls in progress | 1.5 s (limit 30 s) | PASS |
| bale sends during the outage | 0.5 s (limit 5 s) | PASS |
| email sends during the outage | 0.5 s (limit 5 s) | PASS |
| calls open at the stop closed by the resync | 3 of 3, end_estimated | PASS |
| new calls after the restart recorded and ended | 3.5 s (limit 60 s) | PASS |
| no call event written twice | 0 | PASS |
| health turned down | 0.5 s (limit 120 s) | PASS |
| LavinProviderDown fired in Alertmanager | 164.2 s (limit 360 s) | PASS |
| alert mailed to the operations contact | 195.1 s (limit 420 s) | PASS |
| caught up after the restart | 51.7 s (limit 120 s) | PASS |

#### Bot API (Bale) (`bot-api` stopped)

| Check | Value | Result |
|---|---|---|
| email sends during the outage | 0.5 s (limit 5 s) | PASS |
| the stand-in got each waiting send once | 5 expected, counts 1, 1, 1, 1, 1 | PASS |
| one `sent` receipt per waiting send | 5 expected, counts 1, 1, 1, 1, 1 | PASS |
| health turned down | 40.7 s (limit 120 s) | PASS |
| LavinProviderDown fired in Alertmanager | 176.3 s (limit 360 s) | PASS |
| alert mailed to the operations contact | 207.1 s (limit 420 s) | PASS |
| caught up after the restart | 55.1 s (limit 120 s) | PASS |

#### Mail server (`greenmail` stopped)

| Check | Value | Result |
|---|---|---|
| bale sends during the outage | 0.5 s (limit 5 s) | PASS |
| the mailbox got each waiting mail once | 5 expected, counts 1, 1, 1, 1, 1 | PASS |
| one `sent` receipt per waiting send | 5 expected, counts 1, 1, 1, 1, 1 | PASS |
| health turned down | 14.1 s (limit 120 s) | PASS |
| LavinProviderDown fired in Alertmanager | 175.4 s (limit 360 s) | PASS |
| alert mail after the mail server is back | 33.1 s (limit 420 s) | PASS |
| caught up after the restart | 31 s (limit 120 s) | PASS |

#### API traffic per phase (unaffected flows: CRM, BPM, inbox)

| Phase | Length | Requests | Read p50 / p95 ms | Write p50 / p95 ms | Failed |
|---|---|---|---|---|---|
| baseline | 124 s | 2430 | 15 / 31 | 40 / 76 | 0 |
| PBX | 247 s | 4803 | 13 / 31 | 40 / 79 | 0 |
| Bot API (Bale) | 262 s | 5093 | 17 / 33 | 38 / 77 | 0 |
| Mail server | 206 s | 3996 | 16 / 35 | 41 / 84 | 0 |

| Check | Value | Result |
|---|---|---|
| PBX: read p95 within NFR-004 | 31 ms over 3842 reads (limit 500 ms) | PASS |
| PBX: write p95 within NFR-004 | 79 ms over 961 writes (limit 1000 ms) | PASS |
| PBX: API kept answering | 0 failed of 4803 (limit 0.1 %) | PASS |
| Bot API (Bale): read p95 within NFR-004 | 33 ms over 4073 reads (limit 500 ms) | PASS |
| Bot API (Bale): write p95 within NFR-004 | 77 ms over 1020 writes (limit 1000 ms) | PASS |
| Bot API (Bale): API kept answering | 0 failed of 5093 (limit 0.1 %) | PASS |
| Mail server: read p95 within NFR-004 | 35 ms over 3196 reads (limit 500 ms) | PASS |
| Mail server: write p95 within NFR-004 | 84 ms over 800 writes (limit 1000 ms) | PASS |
| Mail server: API kept answering | 0 failed of 3996 (limit 0.1 %) | PASS |

#### After the traffic

| Check | Value | Result |
|---|---|---|
| every Bale send of the run settled | 0 s (limit 180 s) | PASS |
| stand-in accepted = Bale messages marked sent | 1710 accepted, 1710 sent | PASS |
| no Bale message with two `sent` receipts | 0 | PASS |
| no dead letters on the channel or call follow-up consumers | 0 | PASS |

## Earlier runs

- **Run 1** (started 2026-12-10T13:43Z): all checks passed but one: the calls open at the PBX stop were not closed by the resync. A graceful `docker compose stop` lets Asterisk hang the calls up and report it over AMI before the link closes, so there was nothing to resync. The PBX outage is now a `kill` (a crash).
- **Run 2** (2026-12-10, PBX killed at 14:03Z): the PBX resync passed. The machine went to sleep during the mail outage, so the run is not valid, but it showed two real gaps, both fixed before run 3:
  - **Dead letters after a long outage (`packages/events`).** A consumer dead-lettered an event once JetStream's delivery count reached `maxAttempts`, but that count also includes the redeliveries of a deferred event (open circuit breaker). 4 email sends deferred through the outage were dead-lettered on their first real failure after the restart. Consumers now count real handler failures in `evnt.delivery_failure` (migration 0073); deferrals never count. Integration test `counts real failures apart from deferrals` (5 deferrals, 2 failures, then success, `maxAttempts` 3) fails on the old code and passes now. In run 3 the same 4 sends each had 1 failure right after the restart and were then sent.
  - **Call follow-up dead letters.** `cti-follow-up` parked the ended calls in the dead-letter queue because the tenant had no `callcenter` board (by design: they can be replayed once the board exists). The chaos seed now creates the board, as an install has.
- Also part of T-418: the channel `lavin.provider.up` sample is 0 while an active account's last health check failed, not only while the breaker is open, so the alert holds between the breaker's probes and does not depend on traffic.

## Notes

- `LavinProviderDown{kind="ai"}` also fires in this project because it runs no AI gateway; the checks read only the outage's provider.
- Alert latency is set by the alert rule's `for: 2m` and Alertmanager's `group_wait: 30s` (T-412), not by the outages.
- Single-node compose stack, one process each for the API, the worker and the CTI gateway.
- Commands: `pnpm chaos:run`; tests `packages/events` `npx vitest run src/events.integration.test.ts` (4/4), `apps/worker` `src/kpi-09.integration.test.ts` (1/1) and `src/ops-metrics.test.ts` (2/2), `apps/api` `src/content-publish.integration.test.ts` (7/7), `tools/acceptance` `src/chaos-traffic.test.ts` (2/2).
