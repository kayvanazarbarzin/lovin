-- 0114 — BPM cards whose engine task ended off the board (T-562, owner 2026-12-18). When Flowable
-- ends a user task without a move on its board (the instance cancelled, an interrupting timer, a
-- module completing the task itself), the projector closes the card: `ended_at` and `end_reason`
-- are set, the card leaves the board, WIP counts and the open-task numbers, and stays readable by
-- id. A card decided on the board (moved into an outcome column) is never ended.
ALTER TABLE task.task
  ADD COLUMN ended_at   timestamptz,
  ADD COLUMN end_reason text CHECK (end_reason IN ('completed', 'cancelled')),
  ADD CONSTRAINT task_end_check CHECK ((ended_at IS NULL) = (end_reason IS NULL)
    AND (ended_at IS NULL OR kind = 'bpm'));
