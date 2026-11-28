-- 0015 — schema `meet` (ADR-007, T-124): Jitsi meetings created from a lead or deal.
-- Jitsi keeps no state Lavin needs; a meeting row is the room's only record. `room_name` is random
-- (not guessable from ids) and is the only room a token minted for this meeting opens.
-- `contact_id` (Lavin id of the deal's contact) puts the meeting on the contact's Timeline 360.
CREATE SCHEMA meet;

CREATE TABLE meet.meeting (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  room_name        text NOT NULL UNIQUE CHECK (room_name ~ '^[a-z0-9]{16,64}$'),
  title            text NOT NULL,
  related_type     text NOT NULL CHECK (related_type IN ('lead','deal')),
  related_id       uuid NOT NULL,
  contact_id       uuid,
  team_id          uuid REFERENCES orgs.team(id),
  business_unit_id uuid REFERENCES orgs.business_unit(id),
  created_by       uuid NOT NULL REFERENCES orgs.user_profile(id),
  starts_at        timestamptz NOT NULL,
  ends_at          timestamptz NOT NULL CHECK (ends_at > starts_at),
  version          bigint NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX meeting_by_contact ON meet.meeting (tenant_id, contact_id, starts_at DESC)
  WHERE contact_id IS NOT NULL;
CREATE INDEX meeting_by_related ON meet.meeting (tenant_id, related_type, related_id);

-- Users invited by profile; customers by name (and optional email) and join through a link that
-- carries a token for this meeting's room only.
CREATE TABLE meet.invitee (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES orgs.tenant(id),
  meeting_id   uuid NOT NULL REFERENCES meet.meeting(id),
  kind         text NOT NULL CHECK (kind IN ('user','customer')),
  user_id      uuid REFERENCES orgs.user_profile(id),
  display_name text NOT NULL,
  email        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'user') = (user_id IS NOT NULL)),
  UNIQUE (meeting_id, user_id)
);
CREATE INDEX invitee_by_user ON meet.invitee (tenant_id, user_id) WHERE user_id IS NOT NULL;

GRANT USAGE ON SCHEMA meet TO lavin_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA meet TO lavin_app;
ALTER DEFAULT PRIVILEGES FOR ROLE lavin_migrator IN SCHEMA meet
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO lavin_app;
