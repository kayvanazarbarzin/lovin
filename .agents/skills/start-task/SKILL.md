---
name: start-task
description: Start or resume a Lavin task with minimal context (session protocol, AGENTS.md §1). Use at the start of every work session, when the owner asks for the next task, or names a task ID such as T-013.
argument-hint: "[task ID, e.g. T-013]"
---

# Start a Lavin task

If the owner named a task ID, start that task. Otherwise take the active task, or else the first `Status: todo` task whose `Depends:` are all `done`.

1. Read `docs/agent/STATE.md`.
2. Find the task in `docs/agent/TASKS.md` by searching its ID. Read only that block.
3. Read only the files on its `Read:` line (use line ranges; search PRD sections, never read `docs/PRD.md` whole).
4. Set its `Status: doing` and update the "Active task" line in `docs/agent/STATE.md`.
5. Reply with a plan of at most 5 bullets and the exact `Done when:` commands you will run. Then implement.
