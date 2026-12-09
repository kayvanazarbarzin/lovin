-- 0054 — campaign approval and scheduled run (PRD MKT-005, T-325). A campaign goes through
-- BPM-CAMPAIGN-01: draft → in_review → in_approval → scheduled → running → completed, with rework
-- (changes_requested), rejection, withdrawal (back to draft) and cancellation. Every decision is an
-- append-only step with its actor (none for the engine's timers) and, for rework, rejection or
-- cancellation, the reason. The approver is kept for the broadcasts the run creates; everyone who
-- changed or sent the plan is an author, and no author (nor the owner) may approve it.
-- A touchpoint of an approved campaign whose content is approved runs once at its time: a channel
-- post (a `cntn.publication` of the content, T-324) to `chat_id`, or a broadcast to its segment
-- (T-211). Both rows name the touchpoint, unique, so a touchpoint can never be sent twice.
ALTER TABLE mktg.campaign DROP CONSTRAINT campaign_status_check;
ALTER TABLE mktg.campaign ADD CONSTRAINT campaign_status_check
  CHECK (status IN ('draft', 'in_review', 'in_approval', 'changes_requested', 'scheduled',
                    'running', 'paused', 'completed', 'cancelled', 'rejected'));
ALTER TABLE mktg.campaign
  ADD COLUMN submitted_by uuid REFERENCES orgs.user_profile(id),
  ADD COLUMN approved_by  uuid REFERENCES orgs.user_profile(id),
  ADD COLUMN author_ids   uuid[] NOT NULL DEFAULT '{}';
CREATE UNIQUE INDEX campaign_process_idx ON mktg.campaign (process_instance_id);

CREATE TABLE mktg.campaign_step (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES orgs.tenant(id),
  campaign_id uuid NOT NULL REFERENCES mktg.campaign(id),
  step        text NOT NULL CHECK (step IN ('submit', 'review', 'approve', 'revise', 'scheduled',
                'running', 'start', 'finish')),
  outcome     text NOT NULL CHECK (char_length(outcome) BETWEEN 1 AND 40),
  reason      text CHECK (char_length(reason) BETWEEN 1 AND 2000),
  -- null = the process itself (a timer started or ended the campaign)
  actor_id    uuid REFERENCES orgs.user_profile(id),
  -- clock time, so steps keep their order even inside one transaction
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX campaign_step_campaign_idx ON mktg.campaign_step (campaign_id, created_at);
-- Decisions are history: the application may add steps, never change or remove them.
REVOKE UPDATE, DELETE ON mktg.campaign_step FROM lavin_app;

ALTER TABLE mktg.touchpoint DROP CONSTRAINT touchpoint_status_check;
ALTER TABLE mktg.touchpoint ADD CONSTRAINT touchpoint_status_check
  CHECK (status IN ('planned', 'scheduled', 'running', 'done', 'failed', 'cancelled'));
ALTER TABLE mktg.touchpoint
  ADD COLUMN chat_id    text CHECK (char_length(chat_id) BETWEEN 1 AND 64),
  ADD COLUMN started_at timestamptz,
  ADD COLUMN error      text CHECK (char_length(error) BETWEEN 1 AND 200),
  ADD CHECK ((status = 'failed') = (error IS NOT NULL));
CREATE INDEX touchpoint_due_idx ON mktg.touchpoint (tenant_id, scheduled_at)
  WHERE status = 'planned';

ALTER TABLE cntn.publication ADD COLUMN touchpoint_id uuid REFERENCES mktg.touchpoint(id);
CREATE UNIQUE INDEX publication_touchpoint_idx ON cntn.publication (touchpoint_id);
ALTER TABLE chnl.broadcast ADD COLUMN touchpoint_id uuid REFERENCES mktg.touchpoint(id);
CREATE UNIQUE INDEX broadcast_touchpoint_idx ON chnl.broadcast (touchpoint_id);
