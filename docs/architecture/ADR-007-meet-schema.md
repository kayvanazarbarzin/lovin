# ADR-007 — `meet` schema and Jitsi room tokens

- Status: Accepted (owner approval 2026-11-28, T-124)
- Refs: ADR-000 §4 (Jitsi), AGENTS.md §4–§5, PRD E17.F1, permission matrix `meeting.*`

## Context
Sales and support schedule video meetings from a lead or deal (BPM-LEAD-01 "Book meeting/Jitsi").
Jitsi Meet is self-hosted (Apache-2.0) and keeps no business state: who may enter which room, for
which customer, and the link to the CRM record must live in Lavin. `meet` is a reserved schema name;
a new schema needs an ADR and the owner's approval.

## Decision
1. Migration `0015_add_meet_schema.sql` creates schema `meet`, owned by API module
   `modules/meetings`:
   - `meet.meeting` — random `room_name`, title, `related_type` (lead | deal) + `related_id` (Lavin
     ids), `contact_id` (the deal's contact, for Timeline 360), team/business unit/creator for scope,
     `starts_at`/`ends_at`.
   - `meet.invitee` — invited users (by profile) and customers (by name, optional email).
2. **Rooms open only with a Lavin token.** Compose profile `meet` runs jitsi web/prosody/jicofo/jvb
   (`stable-11031`, pinned by digest) with `AUTH_TYPE=jwt`, guests and anonymous rooms off. The API
   mints HS256 tokens (`iss` = app id, `aud` = `jitsi`, `sub` = XMPP domain, `room` = the meeting's
   room name) with the secret `meet.jitsi_app_secret` from `conf.secret_ref`; Prosody holds the same
   secret (`JITSI_APP_SECRET`). Tokens expire 30 minutes after the meeting's end and are not valid
   before 15 minutes ahead of its start.
3. **Who gets a token.** Users: `meeting.room.join` and either the meeting in their join scope
   (tenant / business unit / team / own = creator) or an invitation; else 404 + audit. Customers:
   a user with `meeting.room.create` over the meeting requests a link for an invited customer; the
   token names that customer and opens only that room. No public endpoint; the link is sent by the
   user. Moderator = the creator.
4. A new meeting writes `meeting.created.v1` to the outbox and an audit row in its transaction.

## Alternatives considered
- Tables in `sale`: meetings are not CRM projections (ADR-006 keeps `sale` read-only).
- Jitsi secure-domain (username/password) instead of JWT: customers would need accounts.
- A public "join by invitation code" endpoint: more attack surface; not needed while users send links.

## Consequences
- + Room access is decided by Lavin's RBAC; a leaked link stops working after the meeting.
- − The secret exists twice (`.env` for Prosody and `conf.secret_ref`); rotating means changing both.
- − Recording (`meeting.room.record`) and Jitsi-side events (join/leave) are not covered yet.

## Implementation note (T-526, 2026-12-12)
Room policy without recording (owner 2026-12-12; recording is T-543). Moderator = the creator and
the user invitees created with `moderator: true` (`meet.invitee.moderator`, migration 0093); the
token's `context.user` carries `moderator` and `affiliation` (`owner` / `member`). Jitsi enforces it
with Jicofo auto-owner off (`ENABLE_AUTO_OWNER=false`) and prosody's `token_affiliation` (shipped in
the pinned image). A meeting with an invited customer is a customer meeting; under
`meet.guest_lobby` (snapshot in `meet.meeting.guest_lobby`) the customer's token has `lobby: true`
and `token_lobby_ondemand` (contrib plugin in the same image, Apache-2.0, with `persistent_lobby`)
holds them in the lobby until a moderator admits them. `meet.max_minutes_internal` /
`meet.max_minutes_customer` cap the length at creation (422 `MEETING_TOO_LONG`); tokens still end
30 minutes after the meeting. All of this sits behind the tenant flag `feature.meetings.room_policy`
(off by default, PRD §4): while it is off a new meeting stores no chosen moderators, no guest lobby
and no length cap, so only the organiser moderates (the T-124 token rule). Auto-owner stays off in
both cases, so a guest never becomes owner by joining first.

**Implementation note (T-543, recording).** A room token carries `context.features`
(`recording`, `livestreaming: false`). `recording` is true only for a moderator who also holds
`meeting.room.record` on the meeting's scope while the tenant flag `feature.meetings.recording` is on
(off by default); Prosody's `filter_iq_jibri` (shipped in the pinned image) refuses a Jibri start or
stop from any other token. Jibri (profile `meet-record`, one recording per container) is built from
the pinned upstream Dockerfile with Debian's Chromium (owner, 2026-12-13). It writes
`<session>/<room>_<time>.mp4` into `MEET_RECORDINGS_DIR`; the Lavin finalize script marks the folder
complete. The worker job `meeting-recordings` (every 30 s) matches the file to its meeting by room
name, streams it sealed (per-file AES-256-GCM key wrapped by the KEK, NFR-009) into the object store
as `<tenant>/meet/recordings/<id>`, stores `meet.recording` (migration 0098) with
`retain_until = recorded time + meet.recording_retention_days` (default 90) and an audit row, then
deletes the folder. `GET /meetings/recordings` and `GET /meetings/recordings/{id}/file` need
`meeting.recording.view` on the meeting's scope (out of scope: an audited 404); the API decrypts
while it streams and audits every download. The hourly retention job removes the object, marks the
row deleted and writes an audit row. No outbox event; transcripts of recordings (T-517) are not
built.
