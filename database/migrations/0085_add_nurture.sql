-- 0085 — nurture programs (T-514, MKT-011, ADR-008 §2 amendment 5). A program is a versioned list
-- of steps (wait, send on a channel, branch on an event, exit); versions are never edited, and an
-- enrolment keeps the version it started on. One enrolment per program and CRM contact. The
-- worker runs one step of an enrolment at a time under a lease; a step and its log row, its send
-- request and its events commit together, so a killed worker repeats nothing. Branches only jump
-- forward, so each step of an enrolment runs at most once (the log's key). Behind
-- `feature.marketing.nurture`.
CREATE TABLE mktg.nurture_program (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused')),
  -- Enrol the contact of this event automatically (null: only by hand or from a segment).
  trigger_event    text CHECK (trigger_event IN ('lead.created.v1', 'deal.won.v1')),
  -- Leave the program as soon as the contact converts this way (null: never early).
  exit_on          text CHECK (exit_on IN ('deal_won', 'form_submitted')),
  current_version  int NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  created_by       uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  version          bigint NOT NULL DEFAULT 1
);
CREATE INDEX nurture_program_unit_idx ON mktg.nurture_program (tenant_id, business_unit_id);

CREATE TABLE mktg.nurture_version (
  program_id uuid NOT NULL REFERENCES mktg.nurture_program(id),
  number     int NOT NULL CHECK (number >= 1),
  tenant_id  uuid NOT NULL REFERENCES orgs.tenant(id),
  steps      jsonb NOT NULL CHECK (jsonb_typeof(steps) = 'array'),
  created_by uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (program_id, number)
);

CREATE TABLE mktg.nurture_enrollment (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES orgs.tenant(id),
  program_id      uuid NOT NULL REFERENCES mktg.nurture_program(id),
  version_number  int NOT NULL,
  crm_contact_id  text NOT NULL,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'exited')),
  exit_reason     text CHECK (exit_reason IN ('completed', 'converted', 'unsubscribed')),
  step_index      int NOT NULL DEFAULT 0 CHECK (step_index >= 0),
  step_started_at timestamptz NOT NULL DEFAULT now(),
  next_run_at     timestamptz NOT NULL DEFAULT now(),
  lease_owner     uuid,
  lease_until     timestamptz,
  entered_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (program_id, crm_contact_id),
  FOREIGN KEY (program_id, version_number) REFERENCES mktg.nurture_version (program_id, number),
  CHECK ((status = 'exited') = (exit_reason IS NOT NULL))
);
CREATE INDEX nurture_enrollment_due_idx ON mktg.nurture_enrollment (next_run_at)
  WHERE status = 'active';

CREATE TABLE mktg.nurture_step_log (
  enrollment_id uuid NOT NULL REFERENCES mktg.nurture_enrollment(id),
  step_index    int NOT NULL,
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  kind          text NOT NULL CHECK (kind IN ('wait', 'send', 'branch', 'exit')),
  outcome       text NOT NULL CHECK (outcome IN ('waited', 'sent', 'skipped', 'branched', 'exited')),
  reason        text,
  message_id    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (enrollment_id, step_index)
);

-- A click on a nurture message's tracked link (`/l/<code>?nurture=<enrolment>`).
CREATE TABLE mktg.nurture_event (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrollment_id uuid NOT NULL REFERENCES mktg.nurture_enrollment(id),
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  kind          text NOT NULL CHECK (kind IN ('link_clicked')),
  occurred_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX nurture_event_enrollment_idx ON mktg.nurture_event (enrollment_id, occurred_at);

REVOKE UPDATE, DELETE ON mktg.nurture_version, mktg.nurture_step_log, mktg.nurture_event
  FROM lavin_app;
