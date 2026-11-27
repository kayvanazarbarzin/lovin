-- Rollback may only restore values that were once active; proposals that were replaced before
-- activation keep activated_at NULL. The second approver of a critical change is never its author.
ALTER TABLE conf.value
  ADD COLUMN activated_at timestamptz,
  ADD CONSTRAINT value_second_approver CHECK (approved_by IS NULL OR approved_by <> actor_id);
