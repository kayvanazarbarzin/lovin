# PoC T-023: Asterisk AMI gateway

**Date:** 2026-11-27 · **Task:** T-023 · **Refs:** ADR-005 §CTI, PRD AT-05 · **Result:** PASS. The design in ADR-005 §CTI holds. One correction is noted under "Findings".

## What was built

- **Test PBX image** (`infra/compose/asterisk`): Alpine 3.20 with Asterisk 20.9.3 and SIPp 3.7.3, both from distribution packages and pinned by digest and version.
  - A PJSIP anonymous endpoint receives calls into context `from-trunk`, which answers and waits for the caller to hang up.
  - The AMI account `lavin-events` is written from the environment at start. It has `read = call,agent,cdr,reporting` and `write = reporting`: it can read events and status, and cannot originate, redirect or hang up calls.
  - Compose profile `cti` (`pnpm stack:up:cti`) runs `asterisk-a`, `asterisk-b` and `sipp` on a separate `phone` network. AMI is published on loopback only.
- **`services/cti-gateway`**:
  - `ami-client.ts`: one TCP connection per PBX. It logs in, sends `Ping` heartbeats, and reconnects with exponential backoff and full jitter, using `backoffDelay` from `@lavin/events`. Events are applied in order through one queue. After every (re)connect it resyncs with `CoreShowChannels`, inside the same queue.
  - `calls.ts`: pure mapping of `Newchannel`, `Newstate Up` and `Hangup` to call facts. A call is keyed by `(pbx_connection_id, linkedid)` and each `uniqueid` is a leg. It uses the PBX `Timestamp` and converts numbers to E.164 (`0912…` → `+98912…`).
  - `store.ts`: every write is a guarded transition: insert-if-absent, or set-if-null for answered and ended. A duplicate or replayed event therefore changes nothing. Each real transition writes one `call.started|answered|ended.v1` event to the outbox in the same transaction. The resync ends calls the PBX no longer reports.
  - The AMI secret is stored in `conf.secret_ref` (KEK envelope, T-015) and read back when the gateway starts, as in production.

## Measurements

The test is `services/cti-gateway/src/cti.integration.test.ts` (`pnpm --filter @lavin/cti-gateway test:integration`). It runs two Asterisk containers, SIPp and PostgreSQL 16 in Testcontainers. Run: 3/3 in 32 s with a cached image.

| Scenario | Result |
|---|---|
| AT-05: 5 + 5 simultaneous inbound calls on PBX A and PBX B | 10 calls stored, 5 per connection. **All 5 `linkedid` values occurred on both PBXs** (same start second, same counters) and were stored as separate calls. Every call: `inbound`, caller `+989121234567`, disposition `answered` |
| Events per call | Exactly one `call.started.v1`, one `call.answered.v1` and one `call.ended.v1` (duplicate query returns 0) |
| TCP stall: PBX A paused 5 s during 3 live calls (heartbeat 1 s) | The heartbeat timed out and the client reconnected after unpause; the `connects` counter increased. The resync matched the 3 live calls without duplicating them. All ended once; 0 duplicate rows or events |
| Gateway away while 2 calls end (stopped, calls finish, restarted) | The resync found no live channels and closed both calls once, as `answered`. `pbx_connection.status = connected` |
| Unit tests | 9/9: AMI framing, header-injection refusal, E.164 cases, event mapping |

## Findings

1. **`linkedid` collides across PBXs in practice, not only in theory.** Two identical PBXs started at the same time produced the same five linkedids. The `(connection_id, linkedid)` key from ADR-005 is required.
2. **AMI does not replay missed events.** Without the resync after reconnect, calls that ended during an outage would stay open forever. With it, the end time is the reconnect time, not the real hang-up time. If exact end times matter for SLAs, use `Cdr`/`Cel` events or the CDR backend for reconciliation.
3. **`call.call.version` is `bigint`, which `pg` returns as a string.** The gateway casts it to `int` for the event envelope. The first test run failed silently until processing errors were exposed through `onError`. Production must log these errors.
4. **ADR-005 says event_id = hash(…).** This PoC dedupes by state transitions instead (guarded updates). A replayed or doubled event cannot emit a second event, and no inbox table is needed in the gateway. Consumers still dedupe by `event_id` in `evnt.inbox`.
5. **SIPp exit codes are unreliable under `docker exec` without a shell.** The test and the compose example run it through `sh -c`.

## Not covered (later tasks)

- `PbxDriver` actions such as originate and transfer, which need the separate `write=originate` account. Queue and agent events, and screen pop over SSE are also out of scope; they belong to T-025 and F3.
- AMI over TLS (`tls` column) and real PBX credentials management UI.
- Mapping `agent_user_id` from the extension.

## T-214 additions (2026-12-04)

- Test PBX: agent endpoints 101–103 (SIPp user agents in the `sipp` container, ports 5071–5073, `direct_media = no`; with direct media Asterisk re-INVITEs the caller and SIPp aborts). `from-trunk` 2000 = agent 101 talks 2 s (`Dial(...,gS(2))`), then the caller is dialed to 102; 3000 = agent 103 rings 3 s, caller gets 480. `cdr_manager` and CEL (`cel_manager`, events ALL) are on.
- Mapping: `DialBegin` names the dialed leg (`DialString` → extension), `DialEnd` sets the leg outcome (`ANSWER/NOANSWER/CANCEL/BUSY/CHANUNAVAIL/CONGESTION` → answered/missed/busy/failed) and the call's `extension` (last answering agent), `BridgeEnter` marks a talking leg, CEL `LINKEDID_END` ends the call exactly. An unanswered call ends as busy/failed from its legs, else missed.
- **Finding 6: CDRs cannot repair an outage over AMI.** `Cdr` (and CEL) events are emitted once at call end and never replayed; `Cdr` has no `LinkedID`. A call that ends while AMI is down still gets the reconnect time as `ended_at`. Exact times need a readable CDR store on the PBX (e.g. Issabel's MySQL `asteriskcdrdb.cdr`) — owner decision.
- Two PBXs calling one SIPp agent instance at the same moment made that SIPp exit non-zero (cause not isolated); the reference test runs the agent scenarios one PBX at a time.
