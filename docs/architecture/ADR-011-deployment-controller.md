# ADR-011 — Allowlisted deployment controller with two-step approval (E04.F5)

- Status: **Rejected** (owner decision 2026-12-12, T-529) — no deployment controller is built; E04.F5 is
  closed as out of scope. Host-level changes stay with the operator (runbooks, CLI); the panel never
  changes the host.
- Refs: ADR-000, ADR-003 (RBAC), DECISIONS 2026-12-08 (T-340 bootstrap tier), PRD §13 «محدودیت صریح», KPI-REPORT note 2

## Context
PRD §13 allows host-level changes (firewall, disk, public DNS, NAT, orchestrator) from the panel only
through a deployment controller with allowlisted commands, two-step approval and separate access; the
app must never offer arbitrary shell/SSH or executable uploads. Today every runtime setting has a form
(T-340…T-353, T-501, T-529 worker concurrency) and the bootstrap tier stays in `.env`; nothing in Lavin
can change the host. `admin.deploy.request` / `admin.deploy.approve` exist in the matrix but only guard
settings. The controller is the last KPI-06 gap that needs code (note 2).

## Decision (proposed)
1. **New service `services/deploy-controller`** (own container, profile `deploy`, off by default) on
   the host side, reachable only from the API on an internal network, mTLS + a service token; it is
   the only component with host privileges (Docker socket or a narrowly scoped sudo rule).
2. **Allowlist, not commands:** a versioned catalogue of named actions in the repo, each with a Zod
   parameter schema and a fixed implementation (e.g. `stack.restart{service}`, `stack.pull{profile}`,
   `cert.reload`, `backup.run_now`). No free text reaches a shell; parameters are enums or validated
   values; unknown actions are refused.
3. **Two-step approval in Lavin:** `POST /admin/deploy/requests` (`admin.deploy.request`) stores the
   action, parameters and reason; a different person with `admin.deploy.approve` approves within a
   time limit; only then does the API send the signed request to the controller. Request, approval,
   execution and result are audited (`logs.audit_event`) and evented (`evnt.outbox`).
4. **Separate access:** the two permissions stay on distinct roles (system_admin requests,
   security_admin approves); break-glass cannot approve its own request.
5. The controller reports outcome and logs back; it never sees secrets beyond its own token.

## Alternatives considered
- Close E04.F5 as out of scope: operators keep using their own tooling (Ansible, the host shell);
  KPI-06 stays "partly met" with a documented reason.
- Run actions from the API/worker container with the Docker socket mounted: one compromise = host root.
- A generic job runner (Rundeck, AWX): another heavy service and licence review for a short allowlist.

## Consequences
- (+) Closes the last operational KPI-06 gap without giving the panel unlimited host power.
- (+) Every host change is attributable to two people and replayable from the audit trail.
- (−) A privileged service to build, harden, pen-test and keep in step with the compose files.
- (−) New container, public API and event schema: needs owner approval (AGENTS §2) and its own task.

## Owner approval needed
Yes — it adds a privileged service and public endpoints, and changes the security boundary of the host.

## Owner decision (2026-12-12)
Rejected: the gain is small next to a privileged service with access to the container runtime.
`admin.deploy.request` / `admin.deploy.approve` keep guarding operations settings only. Reopen with a
new ADR if host changes from the panel are ever needed.
