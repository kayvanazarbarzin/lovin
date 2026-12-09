-- 0050 — template studio and render jobs (PRD CNT-009, §7.2, T-317). A template belongs to a brand
-- (= business unit) and has one kind; every change is a new numbered version holding the layout
-- (colours, font size, alignment), never changed afterwards. A render is a job row: the API queues
-- it (draft version + template version + the channel format in force), the worker claims it,
-- stores the image/HTML files in object storage and records them here.
CREATE TABLE cntn.template (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  brand_id         uuid NOT NULL REFERENCES cntn.brand(id),
  kind             text NOT NULL CHECK (kind IN ('story', 'carousel', 'post', 'email', 'landing')),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  current_version  int NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  version          bigint NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX template_brand_idx ON cntn.template (brand_id, kind, name);

CREATE TABLE cntn.template_version (
  template_id uuid NOT NULL REFERENCES cntn.template(id),
  number      int NOT NULL CHECK (number >= 1),
  tenant_id   uuid NOT NULL REFERENCES orgs.tenant(id),
  layout      jsonb NOT NULL CHECK (jsonb_typeof(layout) = 'object'),
  created_by  uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (template_id, number)
);

CREATE TABLE cntn.render (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  draft_id         uuid NOT NULL,
  version_number   int NOT NULL,
  template_id      uuid NOT NULL,
  template_version int NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('story', 'carousel', 'post', 'email', 'landing')),
  format           jsonb NOT NULL CHECK (jsonb_typeof(format) = 'object'),
  status           text NOT NULL DEFAULT 'queued'
                     CHECK (status IN ('queued', 'running', 'done', 'failed')),
  error            text CHECK (error IN ('TEXT_OUTSIDE_SAFE_AREA', 'RENDER_FAILED')),
  files            jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(files) = 'array'),
  attempts         int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  requested_by     uuid NOT NULL REFERENCES orgs.user_profile(id),
  version          bigint NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'failed') = (error IS NOT NULL)),
  FOREIGN KEY (draft_id, version_number) REFERENCES cntn.draft_version (draft_id, number),
  FOREIGN KEY (template_id, template_version) REFERENCES cntn.template_version (template_id, number)
);
CREATE INDEX render_draft_idx ON cntn.render (draft_id, created_at DESC);
CREATE INDEX render_queue_idx ON cntn.render (tenant_id, updated_at)
  WHERE status IN ('queued', 'running');
