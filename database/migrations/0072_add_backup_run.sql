-- 0072 — Backup runs (T-413, NFR-007). One row per base backup of the PostgreSQL cluster
-- (pgBackRest) or snapshot of the files (restic: objects, workflow definitions, realm export),
-- written by the backup agent. The worker exports the newest success per kind for the backup-age
-- alert; /admin/system shows the last result. Installation-wide, so no tenant: a backup holds every
-- tenant's data. Rows are kept as history: the app role may insert and finish a run, never delete.
CREATE TABLE logs.backup_run (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL CHECK (kind IN ('database', 'files')),
  backup_type  text NOT NULL CHECK (backup_type IN ('full', 'incr', 'snapshot')),
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed')),
  -- The folder under the backup root (setting ops.backup_target) the run wrote to.
  target       text NOT NULL,
  -- pgBackRest backup label or restic snapshot id.
  label        text,
  size_bytes   bigint CHECK (size_bytes >= 0),
  error        text CHECK (length(error) <= 1000),
  started_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at  timestamptz,
  CHECK ((status = 'running') = (finished_at IS NULL))
);
CREATE INDEX backup_run_by_kind ON logs.backup_run (kind, started_at DESC);

GRANT SELECT, INSERT, UPDATE ON logs.backup_run TO lavin_app;
