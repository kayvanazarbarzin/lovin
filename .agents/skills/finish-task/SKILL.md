---
name: finish-task
description: Close the current Lavin task and persist memory (End protocol, AGENTS.md §1). Use when a task's work is complete, or when a session ends with the task unfinished.
---

# Finish a Lavin task

1. Run the task's `Done when:` checks. If any fails, fix it or set `Status: blocked` with the reason.
2. In `docs/agent/TASKS.md`: set `Status`, fill `Evidence:` with a one-line summary of the command results.
3. Rewrite `docs/agent/STATE.md` (≤ 60 lines): active/next task, what changed (files), open questions, known risks.
4. Append any design choice to `docs/agent/DECISIONS.md` as one line: `YYYY-MM-DD | TASK-ID | decision | why`.
5. Commit: `<TASK-ID>: <summary>`. Do not push unless asked.
