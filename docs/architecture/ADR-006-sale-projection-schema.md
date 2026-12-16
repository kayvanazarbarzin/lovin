# ADR-006 — `sale` schema: read projection of Corteza CRM records

- Status: Accepted (owner approval 2026-11-27, T-102)
- Refs: ADR-001 §4, AGENTS.md §5, `docs/poc/corteza.md` (condition 3), PRD §14.2

## Context
Corteza is the CRM system of record (ADR-001). Search, Timeline 360, the deal board and SQL reports
need the CRM data inside Lavin's PostgreSQL. The PoC (T-020) projected records into ad-hoc tables in
the test database only. `sale` is one of the reserved schema names; a new schema needs an ADR and the
owner's approval.

## Decision
1. Migration `0006_add_sale_projection.sql` creates schema `sale` with two tables:
   - `sale.crm_record` — one row per Corteza record: `tenant_id`, `entity` (lead | account | contact |
     deal), `record_id` (Corteza id as text), `revision`, `team_id`, `owner_user_id`, `fields` (jsonb),
     `changed_at`, `deleted`, `projected_at`. Key `(tenant_id, entity, record_id)`.
   - `sale.crm_cursor` — the projector's position per `(tenant_id, name)`.
2. **Read-only for the product.** Only the crm-adapter projector (in `apps/worker`) writes it. Writes
   to CRM data go through `CrmRepository` to Corteza; the projection follows within seconds.
3. Corteza soft deletes become `deleted = true`; rows are never removed by the projector.
4. A **reconciliation job** compares, per entity, Corteza's count of live records of the tenant
   with the projection's count. On a mismatch it re-reads the entity in full (revision-guarded
   upsert), so a gap is repaired in one run. It runs in the worker every 15 minutes.
5. `lavin_app` gets DML on `sale` (default privileges as for the other schemas). Scope filters apply
   to it like to any other table (`team_id`, `owner_user_id` are uuids).

6. **Amendment (T-106, 2026-11-27):** `sale.lead_merge` (migration 0007) stores operational
   merge history. Corteza keeps no merge history, so the API crm module writes the merge
   record: snapshot of the kept lead, merged ids, and the moved task links needed for a rollback.

7. **Amendment (T-110, owner approval 2026-11-30):** the sales module owns immutable issue content, rendered PDF,
workflow progress and signed-link consumption in `sale.document_version`. State, audit and
`sale.document.changed.v1` commit together. Quote and contract metadata remain in Corteza.

8. **Amendment (T-537, owner 2026-12-11):** customer groups live in `sale.customer_group` and
`sale.customer_group_member` (migration 0075), owned by the crm module. Rule members are computed
from the account projection by an idempotent worker consumer (on `crm.account.changed.v1` and on
each group version); manual includes/excludes are stored beside them and survive recomputes.
Group saves write `crm.customer_group.changed.v1`, membership changes
`crm.customer_group.membership_changed.v1`, in the same transaction.
9. **Amendment (T-538, owner 2026-12-12):** `sale.document_version.deal_id` (migration 0076,
   nullable) records the deal a sales document version belongs to, so the quote approval decision
   reads the current customer groups of the deal's account from the projection when the version's
   process starts (quotes themselves are not projected). Versions issued earlier have none.
10. **Amendment (T-503, owner 2026-12-11/12):** `sale.territory` and `sale.quota` (migration 0077)
    belong to the sales module, behind `feature.sales.forecast`. A territory is a tenant-wide set of
    customer groups; a deal's territory is derived on read from the account's current group
    membership (no stored link), so it moves with the account. A quota targets one owner (user,
    team, territory or customer group) over a Jalali month or quarter of the tenant's time zone,
    stored as UTC bounds, and names a responsible team that carries its team scope. Overlapping
    live quotas of one owner are refused under a per-owner advisory lock (no `btree_gist`). Saves
    write `sale.territory.changed.v1` / `sale.quota.changed.v1` in the same transaction.
11. **Amendment (T-504, owner 2026-12-12):** `sale.forecast_snapshot` (migration 0078) belongs to
    the sales module: one row per quota owner and week (Saturday, tenant time zone), rewritten by
    the worker until the week ends, holding the figures of the owner's quota running that week
    over the deals of the quota's responsible team. The live forecast is computed on read from the
    deal projection (expected close day and forecast category are Corteza deal fields; the won day
    comes from the audit trail of accepted moves). `sale.report_export.report` also allows
    `forecast`, so the forecast exports as CSV through the existing export job.
12. **Amendment (T-509, owner 2026-12-16):** `sale.erp_connector` (one row per tenant: on/off,
    interval, health, back-off) and `sale.erp_record` (customers, products with prices and invoice
    status read from the ERP, keyed by entity and the ERP's id; rows the ERP no longer returns are
    marked deleted, never removed) (migration 0108) belong to the sales module. They are a
    read-only copy: the ERP stays the system of record, and writes to it are a separate task.
13. **Amendment (T-554, owner 2026-12-16):** `sale.deal_line_set` (one row per deal: version for
    If-Match, the one currency of its lines, the net total) and `sale.deal_line` (product from
    `sale.erp_record`, name/code/unit and unit price copied when the product is added, quantity,
    percentage discount) (migration 0109) belong to the sales module. A product's price is fixed on
    the line once added; VAT is the tenant setting `sales.vat` applied on read. The deal's Corteza
    `amount` follows the net total through the `sale.deal_lines.changed.v1` consumer, and a manual
    amount edit is refused while the deal has lines.
14. **Amendment (T-553, owner 2026-12-16):** `sale.erp_write` (one request to send a won deal to
    the ERP: the payload fixed when asked — contact, lines, totals — the deal's team, unit and owner
    as the approver's scope, the requester and the decider (never the same person), the state
    pending → approved/rejected → sending → sent/failed, the ERP's customer and proforma ids and a
    short failure code) and `sale.erp_customer_link` (a CRM contact → the ERP customer Lavin created
    for it) (migration 0110) belong to the sales module. A deal has at most one request that is open
    or sent (unique index `erp_write_once`), so it reaches the ERP once; a failed or rejected request
    stays and a new one needs a new approval. Only the worker sends, never the API process.

## Alternatives considered

- Read Corteza live for every list and report: too slow for reports and Timeline joins (gate 1 PoC).
- Tables in `cust` (customer identity map): mixes the identity map with CRM records of all entities.
- Copy into Lavin-owned CRM tables and write there: two systems of record; rejected in ADR-001.

## Consequences
- + SQL reports, joins with tasks/cases/calls, and scope filters on CRM data, all offline.
- + A projection that gets corrupted or loses rows can be rebuilt from Corteza (reset the cursor or
  wait for reconciliation).
- − Eventual consistency: a just-written record appears in the projection after the next pull
  (PoC: < 2 s).
- − Count-based reconciliation misses a gap that is offset by an extra stale row; a full re-read
  (cursor reset) covers that case.

## Owner approval needed
Yes (new schema, AGENTS.md §5). Given 2026-11-27.
