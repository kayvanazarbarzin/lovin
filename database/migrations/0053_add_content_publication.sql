-- 0053 — publications of approved content (ADR-008 §1, PRD MKT-007/CNT-014, AT-04, T-324). A
-- publication is one target of a review's approved version: a bot channel (channel account + chat
-- id or @name), optionally with the image of a finished render. At the review's publication time
-- the worker either asks the channel gateway for a native channel post (client_msg_id = the
-- publication id, so a retry never posts twice) and keeps the provider's receipt, or, without a
-- verified `channel_post`, builds an export bundle and opens a "manual publish" card; that one ends
-- only with a person's evidence (an https link and/or a screenshot attached to the card). A
-- success without a receipt or evidence cannot be stored.
CREATE TABLE cntn.publication (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id       uuid NOT NULL REFERENCES orgs.business_unit(id),
  review_id              uuid NOT NULL REFERENCES cntn.review(id),
  draft_id               uuid NOT NULL,
  version_number         int NOT NULL,
  account_id             uuid NOT NULL REFERENCES chnl.account(id),
  chat_id                text NOT NULL CHECK (char_length(chat_id) BETWEEN 1 AND 64),
  render_id              uuid REFERENCES cntn.render(id),
  status                 text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled',
                           'publishing', 'published', 'awaiting_manual', 'failed', 'cancelled')),
  method                 text CHECK (method IN ('native', 'manual')),
  provider_ref           text CHECK (char_length(provider_ref) BETWEEN 1 AND 200),
  bundle                 jsonb CHECK (jsonb_typeof(bundle) = 'object'),
  task_id                uuid REFERENCES task.task(id),
  evidence_url           text CHECK (char_length(evidence_url) BETWEEN 1 AND 2000),
  evidence_attachment_id uuid,
  evidence_by            uuid REFERENCES orgs.user_profile(id),
  evidence_at            timestamptz,
  error                  text CHECK (char_length(error) BETWEEN 1 AND 500),
  requested_by           uuid NOT NULL REFERENCES orgs.user_profile(id),
  version                bigint NOT NULL DEFAULT 1,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (draft_id, version_number) REFERENCES cntn.draft_version (draft_id, number),
  -- never a success without the provider's receipt or a person's evidence
  CHECK (status <> 'published'
         OR (method = 'native' AND provider_ref IS NOT NULL)
         OR (method = 'manual' AND evidence_at IS NOT NULL)),
  CHECK (evidence_at IS NULL OR (evidence_by IS NOT NULL
         AND (evidence_url IS NOT NULL OR evidence_attachment_id IS NOT NULL)))
);
CREATE UNIQUE INDEX publication_target_idx ON cntn.publication (review_id, account_id, chat_id);
CREATE INDEX publication_draft_idx ON cntn.publication (draft_id, created_at DESC);
CREATE INDEX publication_work_idx ON cntn.publication (tenant_id, updated_at)
  WHERE status IN ('scheduled', 'publishing', 'failed');
