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
