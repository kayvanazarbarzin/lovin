-- NULL groups denotes a pre-sync profile; an empty array is an authoritative empty membership.
ALTER TABLE orgs.user_profile
  ADD COLUMN directory_groups text[],
  ADD COLUMN identity_observed_at timestamptz,
  ADD COLUMN directory_active boolean NOT NULL DEFAULT true,
  ADD COLUMN version integer NOT NULL DEFAULT 1;

-- Pin the first local account so recycling a login name cannot repeat the bootstrap grant.
ALTER TABLE orgs.tenant ADD COLUMN break_glass_sub text;
