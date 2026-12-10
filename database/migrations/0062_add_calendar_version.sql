-- 0062 — work calendars edited from /admin/organization (T-348): `version` guards concurrent edits
-- (If-Match), `time_zone` is the calendar's own IANA zone (NULL = the tenant's), and a name is
-- unique in its tenant so admins and SLA policies can tell calendars apart.
ALTER TABLE orgs.work_calendar
  ADD COLUMN version integer NOT NULL DEFAULT 1,
  ADD COLUMN time_zone text CHECK (time_zone ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,2}$');

CREATE UNIQUE INDEX work_calendar_tenant_name ON orgs.work_calendar (tenant_id, name);
