# ADR-008 — Content, marketing and analytics data boundary

- Status: **Proposed** — waiting for the owner's decision (T-301). Nothing below is built before it.
- Date: 2026-12-06
- Refs: ADR-000 §1, §3.6 (one Postgres, several databases), ADR-001 (adapter boundary), ADR-006
  (projection), PRD §3.2, §3.3, §6 (MKT), §7 (CNT), epics E12, E13, E16; tasks T-311…T-333

## Context
F4 adds the content studio (E12), marketing (E13) and analytics (E16). PRD §3.2 names the owner of
"page, article, creative asset, template and brand guide versions" as **"Payload CMS / Content Studio
module"**, and §3.3 proposes Payload as the CMS. ADR-000 already reserves a `payload` database and
says users never see the Payload admin. The tasks need:

- Brand Core, brief, idea and draft **versions** that an approval process freezes (T-312, T-315,
  T-316), AI provenance and source refs on each version (T-318), brandguard results (T-319).
- Approval moves through Flowable and the kanban (T-316, T-325), RBAC `content.*` / `marketing.*`
  with business-unit scope, audit, and `evnt.outbox` events **in the same transaction** (AGENTS §4).
- Duplicate idea detection with trigram + embedding similarity (T-313), a calendar that merges
  content items and touchpoints (T-323), metrics and analytics joins with CRM, channels and cases
  (T-327…T-330), all offline (T-333).
- Assets with usage rights stored via `packages/files` (SeaweedFS + ClamAV, T-314).

Where Brand Core / brief / idea / draft versions live decides most of the F4 design, so it must be
one owner, never two.

## Options for the content owner

| | A. Payload owns content | B. Lavin owns content; Payload = web delivery only | **C. Lavin owns content; no Payload in F4** (recommended) |
|---|---|---|---|
| Where studio data lives | Payload collections in DB `payload` | Lavin schema `cntn` | Lavin schema `cntn` |
| Payload's role | system of record behind `services/content-adapter` | receives approved landing pages/articles as a publish target | none; landing pages rendered by `apps/web` from approved versions |
| Same-transaction outbox | no — Payload hooks need their own outbox in DB `payload` + a relay (like the Corteza cursor) | yes for studio data; the web publish is an outbound call with a receipt | yes |
| Calendar, duplicate search, analytics joins | need a projection of Payload data into Lavin (second copy, reconciliation) | direct SQL | direct SQL |
| Approval freeze, AI provenance, brandguard | mapped onto Payload's draft/version model + custom fields | Lavin tables | Lavin tables |
| Editor | Payload's Lexical editor lives in its admin UI, which users never see → `apps/web` needs its own editor anyway | own editor | own editor |
| Migrations | Payload/Drizzle-generated, not our plain-SQL rule | plain SQL | plain SQL |
| New container / npm deps | `services/content-cms` (Payload 3 on Next.js); `payload`, `@payloadcms/next`, `@payloadcms/db-postgres`, `@payloadcms/richtext-lexical`, `graphql`; image resizing needs `sharp` (libvips binaries are LGPL — not on our allowlist, so resizing would stay off) | same as A | none |
| Version risk | Payload 3.9x is current; v4 is in beta → a major upgrade soon after we start | same | — |
| RAM on the single server (ADR-000 §5) | one more Next.js process + DB | same | — |

**Recommendation: C.** Every reason Payload was chosen sits in its admin UI (editor, live preview,
media UI, access rules), and ADR-000 hides that UI from users. What is left — versioned rows with a
JSON body — is a few tables, while Payload would add a container, a database, a second outbox, a
projection and a major-version upgrade. C keeps one RBAC, one audit trail and one transaction per
change, and works offline with nothing new. If a public website CMS is needed later (MKT-010 SEO,
many web pages), Payload can come back as option B, a publish target, by amending this ADR — the
content model does not change.

## Decision (as proposed; final after the owner picks an option)

### 1. Content studio — schema `cntn` (new; needs approval), module `modules/content`
Owned and written only by `modules/content`. All tables: `tenant_id`, `business_unit_id`
(brand = business unit), `version` where edited concurrently.

- `brand` (one per business unit) · `brand_core_version` (13 sections as jsonb, `status` draft |
  approved | retired, `approved_by` ≠ author; the approved one is current; rollback = approve an
  older version as a new one).
- `brief` · `idea` (normalized text for `pg_trgm`, `embedding vector(1024)` via the AI gateway,
  `task_id` when turned into a task).
- `draft` (format, brief, campaign ref) · `draft_version` (body jsonb, per-block direction,
  `ai_generated`, `prompt_version_id`, `model`, `source_refs`, `brandguard` result, `frozen_at` when
  approved; a new edit after approval = a new version needing approval) · `comment`.
- `asset` · `asset_version` (object key in `packages/files`, scan status, usage rights, licence
  expiry, aspect ratio) · `template`.
- `publication` (draft version → channel account / web, scheduled_at, status, receipt or manual
  evidence) · `metric` (publication, name, value, `source`, `fetched_at`; missing = no row → shown
  `unknown`, never 0).
- Requires `CREATE EXTENSION pg_trgm` (PostgreSQL contrib, already in the image; no new package).

### 2. Marketing — schema `mktg` (reserved; needs approval), module `modules/marketing`
```
workspace 1─* campaign 1─* touchpoint *─1 segment_version *─1 segment
                 │ 1─* cost_entry           │ 1─* short_link 1─* link_click
                 │ 1─* lead_form            └─→ cntn.publication | chnl.broadcast (by id, when run)
```
- `workspace` (goal, market, personas jsonb, budget, KPIs jsonb, owner, period).
- `campaign` (workspace, status, owner, team, period, budget, `process_instance_id`).
- `touchpoint` (campaign, channel, channel account, draft ref, segment version, `scheduled_at`,
  status, UTM jsonb). Running it creates a `cntn.publication` (posts) or a `chnl.broadcast`
  (messages); marketing never writes those tables itself (calls their module API).
- `segment` + immutable `segment_version` (rules jsonb compiled to parameterized SQL). Segment
  preview and broadcast fan-out use **one audience function** (consent + frequency cap + scope).
- `short_link` (code, target, UTM) + `link_click` (time, bot flag; no IP, no user agent kept).
- `lead_form` (fields, consent text) → the existing lead intake.
- `cost_entry` (campaign/touchpoint, amount, currency, period, `source`, imported_at).

Cross-schema references are foreign keys to the owning table (as `chnl.broadcast` →
`orgs.tenant` today); writes stay inside the owning module.

### 3. Analytics — no new schema
Views and materialized views live in the schema of the data they summarise (`sale`, `mktg`,
`care`, `cntn`); a report may read other schemas read-only, as Timeline 360 does today. Each row
keeps `tenant_id`, business unit, team and owner so `scopeFilter` and field policies apply.
`apps/worker` refreshes them `CONCURRENTLY` on a schedule and, debounced, on relevant events.

### 4. Assets
`packages/files` (SeaweedFS + ClamAV) with tenant file policy; downloads by short-lived signed URL;
no second media store.

### 5. Events
`content.*.v1` and `marketing.*.v1` written to `evnt.outbox` in the same transaction as the change;
schemas added to `packages/events` when each task builds them.

## If the owner picks A or B instead
- A: T-311 builds `services/content-cms` + `services/content-adapter`; studio tables in §1 become
  Payload collections; add an outbox collection in DB `payload` with a worker relay, and a read
  projection in Lavin for calendar/search/analytics (an ADR-006-style section). `cntn` is not
  created. Image resizing stays off unless the owner accepts the libvips licence.
- B: §1 as written, plus `services/content-cms` holding only published web pages; `cntn.publication`
  with channel `web` pushes the approved version to it.

## Consequences (option C)
- + One system of record, one RBAC, one audit, events in the same transaction; no new container
  or dependency for this ADR.
- + Calendar, duplicate detection and analytics are plain SQL joins, offline.
- − Versioning, comments and the editor are ours to build (the editor was needed in every option
  because the Payload admin is hidden). The editor library is chosen in T-315 with the owner.
- − Diverges from PRD §3.3 / E12 F1 (Payload). Follow-ups: rewrite T-311 ("content schema and
  module") and E12 F1, amend ADR-000 (§1 diagram, §3.6 database list, §4 stack) and the glossary
  (`brandCore` is no longer "Payload").

## Owner decisions needed
1. Content owner: **C** (recommended), A or B.
2. Approve schema `mktg` as sketched in §2.
3. Approve new schema `cntn` (only if C or B).
4. Analytics as views/materialized views inside owning schemas, no new schema (§3).
5. Containers/deps: none for C. For A/B: the Payload container and the npm packages listed above.
