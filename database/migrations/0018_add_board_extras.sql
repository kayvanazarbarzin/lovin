-- 0018 — kanban card extras (T-117, E08.F5): checklist items, attachments (bytes in object storage,
-- only metadata here), comments with mentions. Subtasks use task.task.parent_id and dependencies use
-- task.dependency (both from 0001).
CREATE TABLE task.checklist_item (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES orgs.tenant(id),
  task_id    uuid NOT NULL REFERENCES task.task(id) ON DELETE CASCADE,
  title      text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  done       boolean NOT NULL DEFAULT false,
  position   int NOT NULL DEFAULT 0,
  version    int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON task.checklist_item (task_id, position);

-- scan_status: not_scanned = antivirus off at upload; pending = scanner unreachable, a worker job
-- retries; clean; infected = object removed, row kept as a trace. Only clean/not_scanned download.
CREATE TABLE task.attachment (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES orgs.tenant(id),
  task_id     uuid NOT NULL REFERENCES task.task(id) ON DELETE CASCADE,
  object_key  text NOT NULL UNIQUE,
  file_name   text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
  file_type   text NOT NULL,
  media_type  text NOT NULL,
  size_bytes  bigint NOT NULL CHECK (size_bytes > 0),
  scan_status text NOT NULL CHECK (scan_status IN ('not_scanned','pending','clean','infected')),
  scan_detail text,
  uploaded_by uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  scanned_at  timestamptz
);
CREATE INDEX ON task.attachment (task_id, created_at);
CREATE INDEX ON task.attachment (created_at) WHERE scan_status = 'pending';

CREATE TABLE task.comment (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES orgs.tenant(id),
  task_id    uuid NOT NULL REFERENCES task.task(id) ON DELETE CASCADE,
  author_id  uuid NOT NULL REFERENCES orgs.user_profile(id),
  body       text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  mentions   uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON task.comment (task_id, created_at);

CREATE INDEX ON task.task (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX ON task.dependency (depends_on_id);
