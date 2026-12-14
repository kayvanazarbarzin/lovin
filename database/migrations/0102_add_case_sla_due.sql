-- T-550: the case's SLA due instant, so the case page can show it. The `sla.due` job of
-- BPM-COMPLAINT-01 writes it when it turns the severity's duration into `slaDueAt` on the working
-- calendar (T-121); cases opened before this migration keep NULL. System-derived, so writing it
-- does not bump `version` (an open page can still close the case with the version it read).
ALTER TABLE care.ticket ADD COLUMN sla_due_at timestamptz;

-- The case list (`GET /cases`) pages newest first within the caller's scope.
CREATE INDEX ticket_created_idx ON care.ticket (tenant_id, created_at DESC, id DESC);
