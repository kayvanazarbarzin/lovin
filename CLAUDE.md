@AGENTS.md

## Claude Code specifics
- The Ruflo skill is installed globally (`docs/agent/SETUP.md`). Swarms only for tasks marked `Mode: swarm` in `docs/agent/TASKS.md`; Ruflo project skills in any task (rules: AGENTS.md §9).
- Use plan mode for any task estimated `M` or larger.
- Prefer the project skills in `.agents/skills/` (`start-task`, `finish-task`, `review-task`, `new-adr`) — they encode the session protocol. If one is not listed as a skill, read its `SKILL.md` and follow it.
