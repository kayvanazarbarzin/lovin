# ADR-014 — Live agent voice: a Persian voice bot on the PBX with hand-off to a person (P2)

- Status: **Accepted** (owner 2026-12-17, T-532): approach, the three containers, espeak-ng as a separate
  program; both TTS candidates measured in the PoC, the owner chooses by listening; tools = all four
- Refs: PRD §4 P2 (live agent voice), PRD §3 (STT/TTS: offline engines, rights and Persian quality
  checked first), CTI-002, CTI-008, CTI-010, ADR-004 §4 (agent tools), ADR-005 §CTI, ADR-010, T-517,
  T-522, T-530 (Grandstream UCM), T-544 (GPU host)

## Context
Callers should be able to get simple answers and actions (case status, a new case, a call-back) from
an automated Persian voice, and reach a person at any time. Everything must run offline on the
owner's hosts, with consent, audit and the existing scopes; a missing bot must not affect P0 calls.

## Decision (proposed)
1. **Audio path.** Asterisk `AudioSocket` (present in the test PBX, Asterisk 20.9.3) streams the call
   as 16-bit PCM over TCP both ways to `services/voice-bot`. PBXs without it (Grandstream UCM) route
   a bot extension over a SIP trunk to a small Lavin **voice edge** Asterisk (profile `voicebot`; GPL
   program run separately, as the test PBX) that does the bridge; hand-off goes back over the trunk.
2. **`services/voice-bot`** (new container, internal network only), per turn: endpointing (voice
   activity + 400 ms silence) → STT through the AI gateway `/v1/transcribe` (T-517 engine) → LLM
   through the gateway with an allowlist of ADR-004 tools (case status, `create_case`, `create_task`
   as call-back, `handoff`) → TTS → audio back. Caller speech interrupts playback (barge-in).
   Turn texts are redacted as T-522 before storage; no audio is kept beyond the recording policy.
3. **TTS = new container `tts-service`** (no network, model mounted, like `stt-service`) running a
   VITS voice on CPU. Candidates to measure: Piper with a Persian voice and the Persian VITS model
   `alifthi/persian-TTS` (CC-BY-4.0, attribution). Correction (T-532 PoC): Piper's own commercial-use
   list names no Persian voice (dataset rights unclear or lessac-derived), so Piper is listening-only.
   Both need espeak-ng (GPL-3.0) for phonemes: allowed only as a separate program inside that
   container, never linked into Lavin code. Excluded: MMS-TTS `fas`, OmniVoice weights, VoxCPM2
   Persian (CC-BY-NC), Nava FA (territory-limited, paid).
4. **Hand-off** on «اپراتور» or key 0, two unclear turns, a refused tool, or 6 turns: the bot says one
   sentence and the CTI driver's `transfer` (ADR-005) sends the call to a queue; a short summary and
   the turn texts are attached to the call for the agent's screen pop.
5. **Consent and safety.** A per-tenant notice plays first (automated answering, processing for the
   answer, key 0 for a person). Account data only after the caller is matched (caller id → contact)
   and, for sensitive items, verified. Every tool call runs as the bot's service principal and is
   audited. Flag `feature.cti.voice_bot` off by default; per-tenant monthly bot minutes (default 0).
6. **Latency budget** (end of caller speech → first bot audio): p50 ≤ 1.5 s, p95 ≤ 2.5 s ≈
   endpointing 0.4 + STT 0.5 + LLM first sentence 0.5 + TTS first chunk 0.2 + transport 0.1 s. The
   CPU LLM profile (ADR-004: ~3 s p50 for a short answer) misses it, so STT and LLM run on the GPU
   host; the PoC measures both hosts. If the job-directory STT runner adds too much, a resident mode
   of the same model behind the gateway is the fallback.

## Alternatives considered
- ARI ExternalMedia (RTP): jitter, codecs and RTP ports to manage; AudioSocket is plain TCP PCM.
- A SIP stack inside the bot instead of the voice edge: PJSIP is GPL to link; other stacks immature.
- Cloud voice APIs: break offline-first; only as a disabled connector (ADR-004).

## Consequences
- + Reuses the STT engine, AI gateway, tools, scopes and CTI transfer; any PBX through a trunk.
- − Usable latency needs the GPU host; three new containers (voice-bot, tts-service, voice edge).
- − Open Persian voices may sound robotic: chosen by listeners in the PoC, not by assumption.

## Owner decisions needed
1. The approach and the three containers; espeak-ng (GPL-3.0, separate program) in the licence matrix.
2. TTS: measure both candidates in the PoC, then you choose by listening (quality, latency, licence).
3. Hardware: STT + LLM on the T-544 GPU server for the bot; TTS on CPU.
4. The bot's tool list and the consent text.
PoC (T-532 «Done when»): SIPp calls extension 4000 on the test PBX with a recorded Persian question →
the bot answers; «اپراتور» → transfer to agent 101; report p50/p95 turn latency on CPU and GPU.

## Implementation notes (T-532 PoC, 2026-12-17)
- Asterisk 20.9 AudioSocket forwards audio only as RTP arrives and does not pass DTMF: key 0 needs
  an AudioSocket with DTMF frames (newer Asterisk, the voice edge) or a dialplan feature code.
- The hand-off is AMI `Redirect` (`transfer`), so the PBX control account needs `write=…,call`. The
  PoC calls the CTI adapter from the bot; production queues a transfer request for cti-gateway, the
  only process on the phone network, like `call.monitor_request`.
- The three data tools need the bot's own service principal and permissions (owner decision); until
  then they hand off with the tool named.
- A one- or two-word turn close to «اپراتور» / «کارشناس» hands off without the model: GPU STT heard
  the single word as «اوکراتو» and the model then picked `callback`. Report: `docs/poc/voice-bot.md`.

## Implementation notes (T-561 voice edge, 2026-12-18)
- Image `infra/compose/voice-edge` (Alpine 3.23, `asterisk-20.15.2-r1`, owner): AudioSocket on 20.15
  sends DTMF frames, so key 0 reaches the bot with no feature code (checked with the test PBX as the
  PBX without AudioSocket, sending the key over the trunk as RFC 4733).
- 20.15 also ends an AudioSocket call after 2 s with no frame either way (hard-coded; 20.9 waits).
  The bot sends one 20 ms silence frame a second while it says nothing, else a DTX phone and a slow
  STT/LLM turn would drop the call.
- The edge accepts calls only from the PBX trunk's address and is the tenant's own CTI connection
  (contexts `from-pbx` / `to-pbx`): the hand-off is the T-559 path unchanged, and the edge dials the
  target (the PBX's queue number) back over the trunk (owner). Each bot call is therefore also a call
  on the edge connection, and the PBX agent's screen pop does not carry the bot's turns (follow-up).
- The trunk contact gets port 5060 when VOICE_EDGE_PBX_ADDRESS has none: without a port PJSIP first
  does NAPTR/SRV lookups (RFC 3263), which waited for DNS timeouts before each call back (seen as a
  hand-off that rang the agent seconds late, or not within the test's 15 s).

## Implementation notes (T-560 data tools, 2026-12-18)
- Three bot-only endpoints (owner): `POST /cti/calls/bot/case-status`, `/case`, `/callback`, each
  with the caller channel's id. The API finds the live call (as the hand-off), matches the caller by
  number to a contact and acts for that contact only; a caller who is no contact is refused and the
  bot hands off. The role `service.voice-bot` holds `crm.contact.view`, `support.case.view`,
  `support.case.create` and `tasks.task.create` at tenant scope (owner); the caller-only limit sits in
  the tools. The API guard confines client `lavin-voice-bot` to the routes reserved for it (route
  config `client`: the hand-off and the three tools), so its token reads nothing through the general
  contact or case routes.
- The bot speaks results from fixed templates (fa.json), never model text; a case or a callback is
  read back and made only on «بله». Every tool call, refusals included, is in `logs.audit_event`.
- A call where the bot opened a case or a callback is linked to it, so the end-of-call follow-up adds
  no callback task; a status read links nothing. Identity check beyond caller ID (§5 "verified for sensitive items") is not done: the
  tools tell only case numbers and statuses.
