# PoC T-020: Corteza CRM gate (ADR-001)

**Date:** 2026-11-27 · **Task:** T-020 · **Corteza:** 2024.9.10 (digest-pinned) · **Decision:** **GO: continue with Corteza behind `crm-adapter`**, with the conditions listed at the end. ADR-001 is updated.

## Setup

- `services/crm-adapter`:
  - `cortezaClient`: a thin REST client.
  - `ensureCrmSchema`: creates namespace `lavin_crm` with modules Lead, Account, Contact and Deal. Each module carries the ownership fields `tenant_id`, `team_id`, `bu_id` and `owner_user_id`.
  - `cortezaCrm`: the `CrmRepository` port (get, search, create, partial update). Lavin's grants become a Corteza query filter that is pushed down to Corteza, and every returned record is checked again against the same rules. Only UUIDs can reach the query text.
  - `startProjector`: pulls changes since a cursor stored in Postgres and writes them into `sale.crm_record`.
- Test: `services/crm-adapter/src/crm.integration.test.ts`, with `CORTEZA_POC_RECORDS=100000` for this run. Corteza and its PostgreSQL run in Testcontainers on a Windows Docker Desktop laptop, next to Lavin's migrated database. 100,000 Lead records were written **through the adapter and Corteza API** with 32 writers spread over 10 teams, at 1,135 records/s.
- Compose profile `crm` (`pnpm stack:up:crm`) runs Corteza on the stack's `corteza` database. Its admin UI is on loopback only, for process_admin and system_admin.

## Gate results (100,000 leads)

| # | Criterion (ADR-001) | Threshold | Measured | Result |
|---|---|---|---|---|
| 1 | CRUD + search Lead through the adapter | p95 < 300 ms | get **11 ms**; text search (`LIKE` on title, tenant scope) **123 ms**; team-scoped list **88 ms**; create **27 ms**; partial update **44 ms** (p95 of 50 calls each; p50: 8 / 98 / 66 / 18 / 28 ms) | **PASS** |
| 2 | Field added in Corteza appears in API output with no code change | no code change | `utm_campaign` added to the module through the Corteza API, the same call as the admin UI. After the module cache TTL, the adapter accepted and returned it; older records show `null` | **PASS** |
| 3 | Team scope (AT-01) | refused without leak | Team A agent: team B lead → `null`, the same as a non-existent id; update → `null`; scoped list has only team A records | **PASS** |
| 4 | Change → projection | < 2 s, no loss after restart | Max lag over 10 creates: **416 ms** (250 ms poll). With the projector stopped, 20 creates, 5 updates and 1 delete were all applied after restart, with the correct revision and the delete flag | **PASS** |
| 5 | Maintenance cost | team evaluation | See below | **ACCEPTABLE with conditions** |

The initial projection of 100,000 records took 464 s with row-by-row upserts. This is a one-time catch-up; batching will cut it a lot (condition 4).

## Maintenance-cost findings

1. **Workflow triggers could not be wired through the API.** `POST /automation/triggers/` stores `stepID = 0` whatever is sent, so the HTTP-request workflow never starts. As a result, change events are pulled instead of pushed. This works (gate 4) but costs a poll every 250 ms per entity. Corteza's change feed should be reviewed again on each upgrade.
2. **API details are discovered, not documented.** Examples:
   - With the web apps on, the API is under `/api`; otherwise it is at the root.
   - DELETE answers `{success}`, not `{response}`.
   - The `auth jwt` CLI prints the token on stderr.
   - A module update must resend the whole field list.
   - A record update replaces the whole value set.

   These are covered in the adapter and its tests, but every Corteza upgrade needs this integration test run.
3. **Record update has no optimistic concurrency in the adapter yet.** It does read-modify-write of the full value set, so two concurrent edits can lose one change. Condition 2 addresses this.
4. **Values are stored as JSONB in one table** (`compose_record.values`) with no field indexes. Search stayed well under the limit at 100k, but `LIKE` grows linearly. Above roughly 1M records, use Corteza's DAL dedicated tables or search on the projection.
5. **No Persian locale**, as known from ADR-001. Users never see Corteza: the Persian UI is Next.js. Only admins use Corteza's English UI.
6. **Service account:** the PoC used a super-admin JWT minted with the CLI (12 h). Production needs a role limited to `lavin_crm` and token rotation (condition 1).

## Conditions for GO

1. A least-privilege Corteza role for `lavin_crm` only, and an automated token refresh (auth client credentials or CLI) with the token in `conf.secret_ref`.
2. Optimistic concurrency for updates: send `revision`/`updatedAt` and refuse on mismatch with 412, or serialize updates per record in the adapter.
3. Migration for `sale.crm_record` and `sale.crm_cursor`. The PoC created them in its test database only; this needs owner approval for the reserved `sale` schema and comes with the F2 CRM epic.
4. A batched projector (one multi-row upsert per page), and `crm.*.changed.v1` outbox events written in the same transaction as the projection.
5. Run this integration test in CI (2,000 records), and run it with 100,000 records before any Corteza upgrade.

If conditions 1–2 cannot be met in F2, the ADR-001b fallback (native CRM on the same `CrmRepository` port) remains open.

## Status of the conditions (F2)

| # | Status | Where |
|---|---|---|
| 1 | **Met (T-103).** Role `lavin-crm-service`: deny on all namespaces, allow on `lavin_crm` (Corteza's default `authenticated` role reads every namespace). Client-credentials auth client; secret in `conf.secret_ref`; tokens renewed in memory. Another namespace → "not allowed to read this namespace". | `services/crm-adapter/src/provision.ts`, `token.ts`; `pnpm crm:setup` |
| 2 | **Met (T-103).** Per-record advisory lock + revision compare → `CrmConflictError` (412). Corteza ignores `revision` but refuses a stale `updatedAt`, which the adapter passes through. | `repository.ts`, `lock.ts` |
| 3 | **Met (T-102).** Schema `sale` approved (ADR-006), migration 0006, reconciliation job. | `projector.ts`, `reconcile.ts` |
| 4 | **Met (T-103).** One transaction per page: multi-row upsert + one `crm.<entity>.changed.v1` per changed row. | `projector.ts` |
| 5 | Open until CI runs again (commits not pushed since T-012). | `crm.integration.test.ts`, `crm-hardening.integration.test.ts` |
