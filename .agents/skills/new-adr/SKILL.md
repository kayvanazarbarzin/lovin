---
name: new-adr
description: Draft a Lavin ADR in the project format for a decision that changes architecture, schemas, dependencies or security. Use when a task needs an ADR or the owner asks for one.
argument-hint: "<decision topic>"
---

# Draft an ADR

The topic is the decision the owner named; ask for it if none was given.

Create `docs/architecture/ADR-NNN-<slug>.md` (next free number) with: Status (Proposed), Context (≤ 5 lines, cite PRD §), Decision, Alternatives considered (≤ 3, one line each), Consequences (+/−), Owner approval needed (yes/no and why). Max 60 lines. Add one line to `docs/agent/DECISIONS.md` pointing to it.
