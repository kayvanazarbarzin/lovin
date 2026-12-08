-- 0046 — content drafts (ADR-008 §1, PRD CNT-005/CNT-007, T-315). A draft belongs to a brand
-- (= business unit) and has one format; every save is a new numbered version holding the blocks
-- (text, per-block direction, library asset for images). Rollback = a new version copying an
-- older one (`restored_from`); versions are never changed. Comments may mention users.
CREATE TABLE cntn.draft (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  brand_id         uuid NOT NULL REFERENCES cntn.brand(id),
  brief_id         uuid REFERENCES cntn.brief(id),
  format           text NOT NULL CHECK (format IN ('article', 'landing', 'email', 'caption', 'cta',
                     'headline', 'video_script', 'call_script', 'objection_reply', 'ad_copy')),
  title            text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  owner_id         uuid NOT NULL REFERENCES orgs.user_profile(id),
  current_version  int NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  version          bigint NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX draft_brand_idx ON cntn.draft (brand_id, updated_at DESC);

CREATE TABLE cntn.draft_version (
  draft_id      uuid NOT NULL REFERENCES cntn.draft(id),
  number        int NOT NULL CHECK (number >= 1),
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  body          jsonb NOT NULL CHECK (jsonb_typeof(body -> 'blocks') = 'array'),
  restored_from int CHECK (restored_from >= 1 AND restored_from < number),
  created_by    uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (draft_id, number)
);

CREATE TABLE cntn.comment (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES orgs.tenant(id),
  draft_id       uuid NOT NULL REFERENCES cntn.draft(id),
  version_number int NOT NULL,
  author_id      uuid NOT NULL REFERENCES orgs.user_profile(id),
  body           text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  mentions       uuid[] NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (draft_id, version_number) REFERENCES cntn.draft_version (draft_id, number)
);
CREATE INDEX comment_draft_idx ON cntn.comment (draft_id, created_at);
