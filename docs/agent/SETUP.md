# Developer & agent setup

Run once per developer machine (VS Code + coding agent). Development tooling only — none of this ships in production images.

## 1. Prerequisites
- Node.js 22 LTS (`.nvmrc`), pnpm 10 (pinned in `packageManager`; `corepack enable`), Docker + Compose v2, Git.
- pnpm supply-chain guards live in `pnpm-workspace.yaml` (7-day `minimumReleaseAge`, `trustPolicy`, `blockExoticSubdeps`); dependency build scripts are blocked unless approved.
- VS Code extensions: GitHub Copilot Chat and/or Claude Code, ESLint, Prettier, Tailwind CSS IntelliSense, Playwright Test, PostgreSQL client of choice.

## 2. Ruflo skill (global, owner decision)
```bash
# Installs the Ruflo skill at user level so every project/agent sees it
npx skills add https://github.com/ruvnet/ruflo --skill ruflo -g
npx skills list -g          # verify "ruflo" is listed
```
Pinning: the fork `kayvanazarbarzin/ruflo` must first be synced with upstream (GitHub → "Sync fork"), then tagged `lavin-pin-<date>`. Record the tag/SHA in `docs/agent/DECISIONS.md`. Update deliberately with `npx skills update -g ruflo` and review the diff; never auto-update.

## 3. Ruflo CLI (pinned via npx — not a repo dependency)
Ruflo's ~700-package dependency tree repeatedly fails the pnpm supply-chain guards (trust downgrades, daily releases), so it stays out of `package.json` (DECISIONS 2026-11-27).
```bash
npx -y ruflo@3.80.8 --version       # always this exact version
npx -y ruflo@3.80.8 doctor          # do NOT use --fix until you have reviewed what it changes
npx -y ruflo@3.80.8 plugins list    # (formerly discover-plugins) — registry is unsigned; install none without review
npx -y ruflo@3.80.8 mcp status
```
Rules: swarms only for tasks marked `Mode: swarm`; project skills in any task (AGENTS.md §9). Never give Ruflo agents real secrets or customer data. `ruflo init` output is committed only after review (see `docs/dev/ruflo-setup.md`).

## 4. Recommended skills (project level, small set to save tokens)
Every installed skill adds its description to the agent's context, so install only what the tasks use.

| Skill | Why | Install |
|---|---|---|
| `ruflo` | orchestration entry point | global (above) |
| `adr-create`, `adr-review` | ADR discipline (every architecture change) | `npx skills add https://github.com/kayvanazarbarzin/ruflo/tree/lavin-pin-2026-11-26 --full-depth -s <skill> -a claude-code github-copilot -y` |
| `migrate-create`, `migrate-validate` | SQL migration hygiene | same pattern |
| `tdd-workflow`, `test-gaps` | test-first and missing-test detection | same pattern |
| `security-scan`, `dependency-check` | per-PR security & dependency audit | same pattern |

Do **not** install `--all` (267 skills): it bloats context on every turn.
After installing, commit `skills-lock.json` so every agent restores the same set: `npx skills experimental_install --frozen-lockfile`.

## 5. Local stack
```bash
cp env.example .env                # fill only local dev values; never commit .env
pnpm stack:up                      # docker compose --env-file .env -f infra/compose/docker-compose.yml --profile core up -d --wait
pnpm install && pnpm db:migrate && pnpm authz:seed && pnpm org:install
pnpm api:dev                       # API on :3001 (needs LAVIN_KEK_FILE, see env.example)
pnpm web:dev                       # web BFF on http://localhost:3000 (sign in as breakglass or an AD user)
```
Profiles: `core` (postgres, valkey, nats, keycloak, api, web, worker), `bpm` (flowable), `crm` (corteza), `cms` (payload), `cti` (asterisk test PBX), `ai` (ollama), `meet` (jitsi), `obs` (observability).
One PostgreSQL instance hosts separate databases: `lavin`, `keycloak`, `flowable`, `corteza`, `payload`.

`pnpm org:install` resolves the enabled local break-glass account in the configured realm and pins its subject to the tenant. Reruns preserve subsequent administrator decisions; each run sets the roles of the service accounts `lavin-voice-bot` and `lavin-worker` again (`service.voice-bot`, `service.worker`). Run `pnpm org:sync` on the Compose host after AD membership changes. It synchronizes the enabled LDAP provider, reads current realm memberships and updates the tenant's profiles. Both operator commands use the existing Keycloak admin credentials on the local loopback port.
