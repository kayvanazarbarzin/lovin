-- 0017 — personal saved views of a kanban board (T-116, E08.F5): a name, a swimlane grouping and
-- card filters. Views only shape what the owner sees; cards are still scope-filtered by the API.
CREATE TABLE task.saved_view (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES orgs.tenant(id),
  board_id   uuid NOT NULL REFERENCES task.board(id) ON DELETE CASCADE,
  owner_id   uuid NOT NULL REFERENCES orgs.user_profile(id),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  swimlane   text NOT NULL CHECK (swimlane IN ('team','campaign','account','assignee','none')),
  filters    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(filters) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, board_id, name)
);
