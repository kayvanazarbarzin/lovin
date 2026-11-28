-- 0011 — SLA working calendar (E09.F2, T-121): whether Iran's official holidays fixed in the
-- solar calendar (Nowruz 1–4, 12–13 Farvardin, 14–15 Khordad, 22 Bahman, 29 Esfand) are days off.
-- A round-the-clock team's calendar turns them off; lunar holidays stay in `holidays`.
ALTER TABLE orgs.work_calendar
  ADD COLUMN official_holidays boolean NOT NULL DEFAULT true;
