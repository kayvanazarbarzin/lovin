-- 0089 — skill-based queues and scheduled calls (T-520, PRD CTI-007, ADR-005 §CTI 2–3; behind
-- `feature.cti.queues`). An agent's skills carry a level 1–5; a PBX queue names the skill it needs.
-- The cti-gateway keeps the queue's dynamic members equal to the agents with that skill who have an
-- extension on the queue's connection, with penalty 5 − level (a higher level rings first), and
-- writes back what it applied (`members`) or why it could not (`error`, e.g. PBX_CAPABILITY_MISSING).
-- It also records the queue's last observed status for supervisors. A dial request may carry
-- `due_at`: it is dialled once at that time through the existing click-to-call flow.
CREATE TABLE call.agent_skill (
  tenant_id uuid NOT NULL REFERENCES orgs.tenant(id),
  user_id   uuid NOT NULL REFERENCES orgs.user_profile(id),
  skill     text NOT NULL CHECK (skill ~ '^[a-z0-9_.-]{1,64}$'),
  level     smallint NOT NULL CHECK (level BETWEEN 1 AND 5),
  PRIMARY KEY (tenant_id, user_id, skill)
);
CREATE INDEX agent_skill_skill ON call.agent_skill (tenant_id, skill);

CREATE TABLE call.queue (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  connection_id uuid NOT NULL REFERENCES call.pbx_connection(id),
  name          text NOT NULL CHECK (name ~ '^[A-Za-z0-9_-]{1,64}$'),
  skill         text NOT NULL CHECK (skill ~ '^[a-z0-9_.-]{1,64}$'),
  sync_status   text NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending', 'synced', 'failed')),
  error         text,
  members       jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(members) = 'array'),
  synced_at     timestamptz,
  waiting       int,
  observed      jsonb,
  observed_at   timestamptz,
  version       int NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, name),
  CHECK ((sync_status = 'failed') = (error IS NOT NULL))
);
CREATE INDEX queue_pending ON call.queue (connection_id) WHERE sync_status = 'pending';
CREATE INDEX queue_skill ON call.queue (tenant_id, skill);

ALTER TABLE call.dial_request ADD COLUMN due_at timestamptz;
DROP INDEX call.dial_request_pending;
CREATE INDEX dial_request_pending ON call.dial_request (COALESCE(due_at, requested_at))
  WHERE status = 'requested';
