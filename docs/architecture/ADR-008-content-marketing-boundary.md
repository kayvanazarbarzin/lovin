# ADR-008 — Content, marketing and analytics data boundary

- Status: **Accepted** — owner approval 2026-12-06 (T-301): option C, schemas `mktg` and `cntn`,
  analytics as views in owning schemas, no new container or dependency.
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

## Decision (option C)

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

## Rejected options, kept for a later amendment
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
- − Diverges from PRD §3.3 / E12 F1 (Payload). Done with this approval: T-311 and E12 F1 rewritten,
  ADR-000 amended, glossary and schema lists updated. The empty `payload` database that the compose
  init script creates is removed in T-311.

## Owner approval
Given 2026-12-06: content owner = C; schema `mktg` as in §2; new schema `cntn`; analytics as
views/materialized views inside owning schemas (§3); no containers or dependencies.

## Amendment 1 (T-505, 2026-12-12) — ad spend sources
`mktg` gains `ad_account` (platform, platform id, unit, currency, `utm_source` = the channel its
spend is reported under), `ad_set` (credited to one campaign and optionally one touchpoint) and
`ad_metric` (one row per ad set and tenant-local day: spend, impressions, clicks, `label`
api|import|manual|estimated, `source`, `import_id`) — migration 0079. Unlike `cost_entry`, a daily
row is replaced by a newer figure for the same day (platforms revise recent days); imports and hand
entries are audited. Behind `feature.marketing.ads`; no new schema, permission or dependency.

## Amendment 2 (T-506, 2026-12-12) — attribution credits
`mktg` gains `attribution_credit` (per tenant, model, won deal, campaign and channel: credit,
share, touches, won instant) and `attribution_refresh` (when and with which lookback/half-life the
tenant's credits were last computed) — migration 0080. The table is derived: a refresh (worker,
hourly; or `POST /reports/marketing/attribution/refresh`) replaces a tenant's rows in one
transaction. Journeys read `sale.crm_record`, `sale.lead_merge`, the audit trail of deal moves and
`chnl.broadcast_recipient` read-only (§3). Behind `feature.marketing.attribution`; settings key
`marketing.attribution`; no new schema, permission or dependency.

## Amendment 3 (T-510, 2026-12-12) — A/B experiments
`mktg` gains `experiment` (per campaign: one touchpoint — target touchpoint_text, metric click —
or one lead form — landing_headline | form_cta, metric submission; minimum sample per arm,
maximum duration, significance 0.01|0.05|0.10, status draft|running|stopped, a result written once
at the stop), `experiment_variant` (keys a–d, weights summing to 100, one baseline; never edited)
and `experiment_exposure` (one row per experiment and subject hash: sha256 of the experiment id and
the visitor or contact id — the id itself is not stored — with its variant and conversion time) —
migration 0082. The public form, short-link and new variant routes assign, expose and convert;
events `marketing.experiment.created|started|stopped.v1`. Behind `feature.marketing.experiments`.

## Amendment 4 (T-512, 2026-12-12) — SEO audit
A public page is an active lead form of a campaign that still runs, served at `<base>/f/<code>`
around the approved version of its landing draft (read through content's `approvedLandingContent`).
One function builds what the page renders for search engines (title, first paragraph as meta
description, canonical, hreflang fa/x-default, schema.org WebPage JSON-LD); the public form answer
carries it and the audit checks it. `mktg.seo_audit` (migration 0083) keeps the last findings per
page; the worker consumer `seo-audit` re-runs the tenant's audit on `content.review.changed.v1`,
`marketing.lead_form.created|updated.v1` and `marketing.campaign.updated.v1`. Base = tenant setting
`ops.public_base_url`, else `LAVIN_WEB_URL` (now also read by the worker). Behind
`feature.marketing.seo`.

## Amendment 5 (T-514, 2026-12-12) — nurture programs
`mktg` gains `nurture_program` (unit, status, optional trigger event and conversion exit),
`nurture_version` (immutable step lists), `nurture_enrollment` (one per program and CRM contact,
its version, step, next run and lease), `nurture_step_log` (one row per step run — its key makes a
repeated step impossible) and `nurture_event` (tracked link clicks) — migration 0085. The runner is
a worker state machine, not a BPMN process (DECISIONS): each step runs in one transaction with its
log row, its `message.send.requested.v1` (client_msg_id derived from enrolment and step) and the
events `marketing.nurture.enrolled|step_sent|exited.v1`. Consent and addresses come from the
broadcasts module's audience statement. Behind `feature.marketing.nurture`.
