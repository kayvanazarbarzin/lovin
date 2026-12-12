-- 0086 — nurture caps and preferences (T-515, MKT-011). A nurture send remembers its channel, so
-- the tenant's frequency cap (`channels.broadcast_frequency_cap`) counts broadcasts and nurture
-- messages together per contact and channel. A program may name a topic and an hourly send limit.
-- A marketing consent may list the topics it covers (null = every topic) and be the contact's
-- preferred channel.
ALTER TABLE mktg.nurture_step_log ADD COLUMN channel text;
CREATE INDEX nurture_step_log_sent_idx ON mktg.nurture_step_log (tenant_id, created_at)
  WHERE outcome = 'sent';
ALTER TABLE mktg.nurture_program
  ADD COLUMN topic text CHECK (char_length(topic) BETWEEN 1 AND 50),
  ADD COLUMN max_per_hour int CHECK (max_per_hour BETWEEN 1 AND 100000);
ALTER TABLE cust.consent
  ADD COLUMN topics text[],
  ADD COLUMN preferred boolean NOT NULL DEFAULT false;
