# Admin configuration audit (T-340, 2026-12-08)

Owner goal: a system administrator sets every deployment and runtime setting through forms in the
admin area, without editing code or project files. Sources: PRD §13 (Configuration Control Plane),
NFR-003 (languages selectable per tenant/user, translations editable from the UI).
Method: every variable in `env.example` was traced to the code that reads it; every admin page and
admin API was listed; each PRD §13 row was checked against them.

## Rules (agent decisions, owner may override)

1. **Bootstrap tier stays in `.env`**, written once at install by a generator (T-353), never edited
   afterwards: the processes need these values before they can read `conf` (database, KEK, broker,
   Keycloak bootstrap and service-client secrets, internal engine URLs, ports, host paths). Putting them
   in the UI is a chicken-and-egg problem and widens the attack surface.
2. **Everything else is runtime tier**: a `conf` setting or `conf.secret_ref` with a form, validation,
   test action, history, approval for critical keys and rollback (T-015 machinery).
3. **Restart-needing settings** (`requiresRestart`) are saved and shown as "restart required" on a
   system status page (T-351). An allowlisted deployment controller that restarts services after
   two-person approval (PRD §13) is a new service → F5 (T-400 expand) with owner approval.
4. Test-only variables (`*_TEST_*`, Samba, SIPp, GreenMail) are not product settings.

## Findings

Legend: ✅ form exists · ⚠️ partial · ❌ no form (env, CLI or SQL only) · 💤 form exists but nothing reads the value.

| Area | Setting | Today | State | Task |
|---|---|---|---|---|
| Identity | LDAP/AD URL, bind DN, bind password, users/groups DN, enabled | `/admin/identity`: setting `identity.ldap` (connect + bind test, second approver) + secret `identity.ldap_bind_password` → Keycloak Admin API; `stack:up` keeps it | ✅ | T-345 |
| Identity | Admin OTP policy | `/admin/identity`: setting `identity.admin_otp` (`iam.role.manage`, second approver) binds the browser flow | ✅ | T-345 |
| Identity | AD sync | worker job every `identity.sync_interval` (default 1 h); `pnpm org:sync` still works | ✅ | T-345 |
| Identity | Users, role bindings, scopes | `/admin/users` (picker, roles editor; sensitive roles need a second approver; admin roles mirrored in Keycloak) | ✅ | T-346 |
| Identity | AD group → role mapping (`auth.group_role_mapping`) | `/admin/users/groups` (`iam.group.map`; a sensitive role needs a second approver; admin roles mirrored in Keycloak) | ✅ | T-347 |
| Identity | Local accounts, disable, session revoke | `/admin/users/new` (temporary password or e-mailed link), account panel on `/admin/users/{id}` (disable/enable, reset password, end sessions) | ✅ | T-347 |
| Identity | Keycloak SMTP (password links) | follows `notify.email_account` automatically; the mail server must offer STARTTLS or SSL with a certificate Keycloak trusts | ✅ | T-347 |
| Organization | Business units, teams, members | `/admin/organization` (create/rename units and teams: `admin.settings.change`; members, team leads, home unit through the user picker: `iam.user.update`; scope filters follow at once; no delete) | ✅ | T-348 |
| Organization | Work calendar (week, hours, holidays) | `/admin/organization` calendars (time zone, work week, hours, official-holidays switch, holiday list; versioned with If-Match; SLA due times read the new values on the next computation) | ✅ | T-348 |
| Organization | `org.week_start` | settings form; `/me` returns it and every Jalali date picker and the editorial calendar start the week on it | ✅ | T-348 |
| Language | `org.locale` | settings form, read by `/me` (T-342) | ✅ | — |
| Language | User language choice | header switcher, `PUT /me/locale`; every web text through `getT`/`useT` (T-342, T-343) | ✅ | — |
| Language | Edit a translation (e.g. fa "خانه" → "صفحه اصلی") | `/admin/translations` (T-344; UI text only, server-generated messages use the bundle) | ✅ | — |
| Language | Admin-defined labels (pipelines, task forms, canned replies, notification templates) | `{fa, en?}` in the settings JSON (plain strings from before still load as Persian); the API answers in the user's language with Persian fallback; notification templates are bundle keys (`/admin/translations`) rendered in the reader's language | ✅ | T-352 |
| Channels | Bale/Telegram/email accounts (create, version, test, activate, rollback) | `/admin/channels` (T-341); email = SMTP + IMAP or POP3 (keep or delete on the server), password or Microsoft 365 / Exchange Online OAuth2 (client credentials), test reports every step: token, DNS, connect, TLS, sign-in, mailbox (T-354) | ✅ | T-341, T-354 |
| Channels | Rubika/webchat accounts | SQL (API refuses these providers) | ❌ | T-341 (owner question) |
| Channels | Bot API base URLs `BALE_/TELEGRAM_/RUBIKA_API_URL`, webhook base `CHANNEL_PUBLIC_URL` | settings `channels.bot_api_urls`, `ops.public_base_url` (critical, SSRF-guarded test; `.env` = first-boot default) | ✅ | T-350 |
| Channels | Proxy, rate limits, broadcast cap, canned replies, first-response SLA | settings | ✅ | — |
| Channels | `notify.email_account` / `notify.bale_account` | settings page with an account picker (T-341); an OAuth2 account sends notifications, but Keycloak password links need a password account (T-354) | ✅ | T-341 |
| CTI | PBX connections, test mode, follow-up, recording retention | `/admin/cti`, settings | ✅ | — |
| CTI | Extension → user mapping | `/admin/cti`, user picker + names of mapped users | ✅ | T-346 |
| AI | Models, remote provider, refusal topics, first responder, prompts | settings, `/admin/ai/*` | ✅ | — |
| AI | `AI_GATEWAY_URL`, `OLLAMA_URL`, `VLLM_URL` | settings `ai.gateway_url`, `ai.ollama_url`, `ai.vllm_url` (read per call) | ✅ | T-350 |
| Files | Upload size/types, antivirus mode | settings | ✅ | — |
| Files | Object storage `S3_*`, ClamAV host/port | settings `files.storage`, `files.antivirus_endpoint` (critical, tested; `.env` only while unset) | ✅ | T-349 |
| Meetings | `JITSI_PUBLIC_URL`, `JITSI_APP_ID`; app secret | setting `meet.jitsi` (URL, app id, domain; read per link); secret `meet.jitsi_app_secret` | ✅ (secrets page: T-351) | T-350 |
| Secrets | Named secrets not tied to a setting (`meet.jitsi_app_secret`, `crm.corteza.client_secret`) | `/admin/system`: name, fingerprint, rotated at; write-only rotate (`GET /admin/secrets`, `PUT /admin/secrets/{name}`) | ✅ | T-351 |
| Operations | `ops.public_base_url`, `ops.log_level` | settings form; log level applied live in the API (`setting.changed.v1`); public base URL used by webhooks, unsubscribe and short links, warning on `/admin/system` when it differs from `LAVIN_WEB_URL` | ✅ | T-351 |
| Operations | Telemetry `OTEL_EXPORTER_OTLP_ENDPOINT` | setting `ops.telemetry_endpoint` (critical, restart) wins over `.env` in API and worker | ✅ | T-351 |
| Operations | Service health / version / pending restarts page | `/admin/system` (API, worker, AI gateway, engines; `LAVIN_VERSION`) | ✅ | T-351 |
| Operations | Backup schedule/target, certificates, reverse proxy, deployment controller | not built | ❌ | T-400 (F5 E18) |
| BPM/CRM | Pipelines, lead scoring, task forms | settings form, raw JSON editor | ⚠️ works, hard to use | later (not scheduled) |

## Bootstrap tier (stays in `.env`, generated by T-353)

`POSTGRES_*`, `LAVIN_DB_PASSWORD`, `LAVIN_APP_DB_PASSWORD`, `KEYCLOAK_DB_PASSWORD`, `FLOWABLE_DB_*`,
`CORTEZA_DB_PASSWORD`, `CORTEZA_JWT_SECRET`, `CORTEZA_ADMIN_TOKEN`, `CORTEZA_API_URL`,
`CORTEZA_CLIENT_ID`, `FLOWABLE_REST_*`, `CORE_API_URL`, `VALKEY_*`, `NATS_*`, `KEYCLOAK_PORT`,
`KEYCLOAK_ADMIN_USER/PASSWORD`, `KEYCLOAK_*_CLIENT_SECRET`, `KEYCLOAK_BREAKGLASS_PASSWORD`,
`KEYCLOAK_WEB_BACKCHANNEL_URL`, `LAVIN_TENANT_ID`, `LAVIN_WEB_URL` (Keycloak redirect URIs),
`OIDC_ISSUER`, `OIDC_JWKS_URL`, `LAVIN_KEK_FILE`, ports (`API_PORT`, `AI_GATEWAY_PORT`,
`WORKER_HEALTH_PORT`, `S3_PORT`), Jitsi container passwords and `JITSI_JVB_ADVERTISE_IPS`,
`CTI_RECORDINGS_DIR` (host path), poll intervals (`CTI_POLL_MS`, `CHANNEL_IMAP_POLL_MS`).

✅ T-353: `pnpm setup:env --host <name>` (`tools/setup-env`) writes `.env` once from `env.example` (random value for every empty password/secret/key/token, new `LAVIN_TENANT_ID`, host in `LAVIN_WEB_URL`, `S3_PUBLIC_URL`, `JITSI_PUBLIC_URL`, `OIDC_ISSUER`) and the KEK file; refuses when either exists; prints names only. Not generated: test fixtures (`*_TEST_*`, `SAMBA_*`), `CORTEZA_ADMIN_TOKEN`/`CORTEZA_CLIENT_ID` (from Corteza after its first start, `pnpm crm:setup`), `JITSI_JVB_ADVERTISE_IPS` (the server's public IP). Install guide: `docs/ops/INSTALL.md`.

## Order (agent decision)

- Wave 1, after T-313 and before T-315: T-341 (channel accounts page), T-342 → T-343 → T-344 (languages).
- Wave 2, after T-333 and before T-400: T-345 … T-352, T-353.
