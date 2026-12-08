-- T-342: the UI language a user chose in Lavin. Separate from `locale`, which identity sync
-- overwrites from Keycloak on every login. NULL = no choice: the tenant's `org.locale` applies.
ALTER TABLE orgs.user_profile
  ADD COLUMN ui_locale text CHECK (ui_locale IN ('fa', 'en'));
