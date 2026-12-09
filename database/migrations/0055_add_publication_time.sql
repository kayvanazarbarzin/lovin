-- 0055 — a publication's own time (T-324c): one approved review can go out on each channel at its
-- own time. NULL = the review's publication time; otherwise the target goes out at the later of
-- its own time and the review's, so nothing is posted before the approved time.
ALTER TABLE cntn.publication ADD COLUMN publish_at timestamptz;
