-- 0016 — user-task forms (T-115, E08.F4). `task_key` is the BPMN user task id; `form_schema` is
-- the form the task was created with (from setting `bpm.task_forms`), pinned so a newer form
-- version never changes what an open task accepts. NULL = the task has no form.
ALTER TABLE task.task
  ADD COLUMN task_key    text,
  ADD COLUMN form_schema jsonb CHECK (form_schema IS NULL OR jsonb_typeof(form_schema) = 'object');
