-- 0058 — AI-generated content (T-318, PRD CNT-004/005, §7.2). An idea or draft version written by
-- the model keeps its provenance in `ai`: prompt key and version, model version, gateway trace,
-- the Brand Core version it was grounded on, the numbered sources it could cite (Brand Core key
-- messages, approved knowledge chunks) and what the fact-claim guard removed. Human rows keep
-- `ai` null. A draft whose current version is AI-generated goes to review only after a person
-- saves a version of their own (accepts it).
ALTER TABLE cntn.draft_version
  ADD COLUMN ai jsonb CHECK (ai IS NULL OR jsonb_typeof(ai) = 'object');
ALTER TABLE cntn.idea
  ADD COLUMN ai jsonb CHECK (ai IS NULL OR jsonb_typeof(ai) = 'object');
