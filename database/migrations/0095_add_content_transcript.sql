-- 0095 — Transcripts and subtitles of content video and audio (T-518, CNT-011, ADR-010 §4). A
-- transcript belongs to one asset and one language; every save is a version whose segments carry
-- times in seconds. A version comes from speech to text (`stt`), a person (`person`) or the AI
-- gateway (`ai`: a translation or rewrite of `source_id`); `stt` and `ai` keep their provenance.
-- While the current version is `ai`, the transcript is not exported or burned in: a person reviews
-- it by saving a version of their own. New media job kinds: `transcript` (the audio as 16 kHz mono
-- WAV for speech to text) and `burn_in` (a WebM copy with the subtitles drawn in).
CREATE TABLE cntn.transcript (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  asset_id         uuid NOT NULL REFERENCES cntn.asset(id),
  language         text NOT NULL CHECK (language ~ '^[a-z]{2}$'),
  source_id        uuid REFERENCES cntn.transcript(id),
  media_job_id     uuid REFERENCES cntn.media_job(id),
  current_version  int NOT NULL DEFAULT 1,
  version          bigint NOT NULL DEFAULT 1,
  created_by       uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX transcript_by_asset ON cntn.transcript (asset_id, created_at);

CREATE TABLE cntn.transcript_version (
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  transcript_id uuid NOT NULL REFERENCES cntn.transcript(id),
  number        int NOT NULL CHECK (number >= 1),
  segments      jsonb NOT NULL CHECK (jsonb_typeof(segments) = 'array'),
  origin        text NOT NULL CHECK (origin IN ('stt', 'person', 'ai')),
  ai            jsonb CHECK ((origin = 'person') = (ai IS NULL)),
  created_by    uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (transcript_id, number)
);

ALTER TABLE cntn.media_job DROP CONSTRAINT media_job_kind_check;
ALTER TABLE cntn.media_job ADD CONSTRAINT media_job_kind_check
  CHECK (kind IN ('probe', 'clips', 'frames', 'transcode', 'cover', 'transcript', 'burn_in'));
