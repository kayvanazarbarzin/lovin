-- T-308 agent tools (ADR-004 §4, AI-007). Every tool call the model proposes becomes one row: the
-- Core API request it maps to (`request` = method, path, body), who asked, and the model trace.
-- High-risk tools wait in `pending` until the same user confirms or rejects; confirming moves the
-- row to `executing` once (a second confirm finds it no longer pending), then `done` or `failed`
-- with the Core API's answer. `handoff` runs at once. The AI never writes business tables itself:
-- the Core API call does, under the principal's own token and permissions.
CREATE TABLE aiml.tool_action (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL,
  tool           text NOT NULL
                 CHECK (tool IN ('create_lead','create_case','create_task','book_meeting','handoff')),
  request        jsonb NOT NULL,
  status         text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','executing','done','failed','rejected')),
  requested_by   uuid,
  decided_by     uuid,
  decided_at     timestamptz,
  trace_id       uuid REFERENCES aiml.response_trace(id),
  correlation_id uuid NOT NULL,
  result_status  int,
  result         jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX tool_action_pending ON aiml.tool_action (tenant_id, requested_by)
  WHERE status = 'pending';
