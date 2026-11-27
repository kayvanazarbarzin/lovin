-- Flowable remains the runtime. Lavin tracks immutable source versions and deployment approval.
CREATE TABLE task.workflow_definition (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES orgs.tenant(id),
  key             text NOT NULL CHECK (key ~ '^[A-Z]+-[A-Z0-9-]+$'),
  kind            text NOT NULL CHECK (kind IN ('bpmn', 'dmn')),
  version         integer NOT NULL CHECK (version > 0),
  xml             text NOT NULL,
  executable_xml  text,
  status          text NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft', 'validated', 'pending_approval', 'deployed', 'retired')),
  simulated_at    timestamptz,
  requested_by    uuid,
  request_key     text,
  approved_by     uuid,
  deployment_id   text,
  rollback_of     uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, key, version),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, rollback_of) REFERENCES task.workflow_definition(tenant_id, id),
  CHECK (simulated_at IS NULL OR executable_xml IS NOT NULL),
  CHECK (status NOT IN ('pending_approval', 'deployed', 'retired') OR
         (requested_by IS NOT NULL AND simulated_at IS NOT NULL)),
  CHECK (status NOT IN ('deployed', 'retired') OR
         (approved_by IS NOT NULL AND deployment_id IS NOT NULL)),
  CHECK (approved_by IS NULL OR (requested_by IS NOT NULL AND approved_by <> requested_by))
);
CREATE UNIQUE INDEX workflow_definition_active
  ON task.workflow_definition (tenant_id, key) WHERE status = 'deployed';
CREATE UNIQUE INDEX workflow_definition_pending
  ON task.workflow_definition (tenant_id, key) WHERE status = 'pending_approval';
CREATE UNIQUE INDEX workflow_definition_request_key
  ON task.workflow_definition (tenant_id, requested_by, request_key) WHERE request_key IS NOT NULL;
