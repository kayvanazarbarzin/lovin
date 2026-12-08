-- 0043 — creative briefs and the idea inbox (ADR-008 §1, PRD CNT-002/CNT-003, T-313). Both belong
-- to a brand (= business unit). An idea keeps its Persian-normalized text for pg_trgm duplicate
-- search and, when the AI gateway is configured, an embedding; files and voice notes are assets
-- of the same unit (T-314). "Idea → task" stores the card id.
CREATE TABLE cntn.brief (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id  uuid NOT NULL REFERENCES orgs.business_unit(id),
  brand_id          uuid NOT NULL REFERENCES cntn.brand(id),
  title             text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  goal              text NOT NULL DEFAULT '' CHECK (char_length(goal) <= 2000),
  audience          text NOT NULL DEFAULT '' CHECK (char_length(audience) <= 2000),
  channel           text NOT NULL DEFAULT '' CHECK (char_length(channel) <= 100),
  format            text NOT NULL DEFAULT '' CHECK (char_length(format) <= 100),
  time_budget_hours int CHECK (time_budget_hours BETWEEN 1 AND 10000),
  constraints       text NOT NULL DEFAULT '' CHECK (char_length(constraints) <= 4000),
  sources           jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(sources) = 'array'),
  owner_id          uuid NOT NULL REFERENCES orgs.user_profile(id),
  version           bigint NOT NULL DEFAULT 1,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX brief_brand_idx ON cntn.brief (brand_id, created_at DESC);

CREATE TABLE cntn.idea (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  brand_id         uuid NOT NULL REFERENCES cntn.brand(id),
  brief_id         uuid REFERENCES cntn.brief(id),
  body             text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  normalized_body  text NOT NULL,
  link             text CHECK (char_length(link) <= 2000),
  asset_id         uuid REFERENCES cntn.asset(id),
  voice_asset_id   uuid REFERENCES cntn.asset(id),
  category         text NOT NULL DEFAULT '' CHECK (char_length(category) <= 100),
  tags             text[] NOT NULL DEFAULT '{}',
  priority         smallint NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
  source           text NOT NULL DEFAULT '' CHECK (char_length(source) <= 200),
  owner_id         uuid NOT NULL REFERENCES orgs.user_profile(id),
  status           text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'converted', 'archived')),
  duplicate_of_id  uuid REFERENCES cntn.idea(id),
  duplicate_score  real CHECK (duplicate_score BETWEEN 0 AND 1),
  task_id          uuid REFERENCES task.task(id),
  embedding        vector(1024),
  version          bigint NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'converted') = (task_id IS NOT NULL))
);
CREATE INDEX idea_brand_idx ON cntn.idea (brand_id, created_at DESC);
CREATE INDEX idea_trgm_idx ON cntn.idea USING gin (normalized_body gin_trgm_ops);
