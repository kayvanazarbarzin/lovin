// Host side of `pnpm acceptance:runbooks` (T-419): the run's own `.env` and KEK, written by
// `pnpm setup:env` into a temporary folder (never the repository's), and the operator commands the
// runbooks name, done against the `lavin-runbooks` project. Values are read from and written to
// that `.env` only; what is printed is names, ids, counts and command output lines.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import {
  compose,
  must,
  OFFLINE,
  projectVars,
  type Env,
  type Outcome,
  type Project,
} from './compose.ts';
import { check, type Check } from './runbooks-check.ts';

export const RUNBOOKS: Project = {
  name: 'lavin-runbooks',
  files: [...OFFLINE.files, 'infra/compose/docker-compose.runbooks.yml'],
  profiles: ['core', 'crm', 'bpm', 'offline'],
};
/** What env.example gained after the local stack's install (T-345, T-412). */
const ADDED_LATER = ['KEYCLOAK_ADMIN_API_CLIENT_SECRET', 'ALERT_WEBHOOK_TOKEN'];

const envFile = (work: string) => join(work, '.env');

/** What `docker compose --env-file <work>/.env` sees, plus the run's own values (`extra`); the
 * API and worker mount the KEK file the `.env` names (docker-compose.runbooks.yml). */
export function stackEnv(work: string, extra: Env = {}): Env {
  const file = parseEnv(readFileSync(envFile(work), 'utf8'));
  const kek = resolve(work, file['LAVIN_KEK_FILE'] ?? '.secrets/lavin.kek');
  return { ...process.env, ...file, ...extra, RUNBOOKS_KEK_FILE: kek, ...projectVars(RUNBOOKS) };
}

/** Replaces one line of the run's `.env`, as the operator does; the value is never printed. */
export function setValue(work: string, name: string, value: string) {
  const text = readFileSync(envFile(work), 'utf8');
  const line = new RegExp(`^${name}=.*$`, 'm');
  if (!line.test(text)) throw new Error(`${name} is not in .env`);
  writeFileSync(
    envFile(work),
    text.replace(line, () => `${name}=${value}`),
  );
}

function setupEnv(work: string, args: string[]) {
  const cli = resolve('tools/setup-env/src/cli.ts');
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: work, encoding: 'utf8' });
  return { status: result.status ?? 1, out: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() };
}

const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const lastLine = (text: string) => text.trim().split('\n').pop() ?? '';
const missingVariable = (text: string) =>
  /required variable \S+ is missing a value/.exec(text)?.[0];

const upgradeCheck = (name: string, ok: boolean, detail: string) =>
  check('install-upgrade', name, ok, detail);

/** A fresh install (`setup:env`), then its `.env` aged to before T-345: `stack:up` refuses it. */
function olderInstall(work: string): Check[] {
  copyFileSync('env.example', join(work, 'env.example'));
  const install = setupEnv(work, ['--host', 'localhost']);
  const wrote = upgradeCheck(
    'setup:env wrote .env and the KEK',
    install.status === 0,
    lastLine(install.out),
  );
  const older = readFileSync(envFile(work), 'utf8')
    .split('\n')
    .filter((line) => !ADDED_LATER.some((name) => line.startsWith(`${name}=`)));
  writeFileSync(envFile(work), older.join('\n'));
  const refused = compose(stackEnv(work), ['config', '--quiet']);
  const reason = missingVariable(refused.stderr);
  const ok = refused.status !== 0 && !!reason;
  return [
    wrote,
    upgradeCheck('stack:up refuses the older .env', ok, reason ?? lastLine(refused.stderr)),
  ];
}

/** install-upgrade.md upgrade steps 4–5 on an `.env` from before T-345: `setup:env --upgrade`
 * adds only the new variables (lines and KEK untouched) and `stack:up` accepts the file. */
export function upgradeDrill(work: string): Check[] {
  const checks = olderInstall(work);
  const kept = readFileSync(envFile(work), 'utf8');
  const kekFile = join(work, '.secrets/lavin.kek');
  const kek = digest(kekFile);
  const upgrade = setupEnv(work, ['--upgrade']);
  const untouched = readFileSync(envFile(work), 'utf8').startsWith(kept) && digest(kekFile) === kek;
  const added = ADDED_LATER.every((name) => upgrade.out.includes(name));
  const ok = upgrade.status === 0 && added && untouched;
  checks.push(
    upgradeCheck('setup:env --upgrade added only the new variables', ok, lastLine(upgrade.out)),
  );
  const accepted = compose(stackEnv(work), ['config', '--quiet']);
  const detail = `config exit ${accepted.status}`;
  checks.push(upgradeCheck('stack:up accepts the upgraded .env', accepted.status === 0, detail));
  return checks;
}

/** Applies realm `lavin` from code again, as every `pnpm stack:up` does. */
export function applyRealm(env: Env) {
  must(env, 'realm import', ['up', '-d', '--no-deps', '--force-recreate', 'keycloak-config']);
  must(env, 'realm import', ['wait', 'keycloak-config']);
}

/** secret-rotation.md "KEK" steps 1–4 (new key file, stop, rotate, `.env`); step 5 is the
 * caller's restart. */
export function rotateKek(work: string, extra: Env): Check {
  const name = `.secrets/lavin-${new Date().toISOString().slice(0, 10)}.kek`;
  const key = `${randomBytes(32).toString('base64')}\n`;
  writeFileSync(join(work, name), key, { flag: 'wx', mode: 0o600 });
  const env = stackEnv(work, extra);
  must(env, 'stop API and worker', ['stop', 'api', 'worker']);
  const mount = `${join(work, name)}:/run/secrets/new.kek:ro`;
  const command = ['node', 'apps/api/src/kek-cli.ts', '/run/secrets/new.kek'];
  const rotated = must(env, 'secrets:rotate-kek', [
    'run',
    '--rm',
    '--no-deps',
    '-T',
    '-v',
    mount,
    'api',
    ...command,
  ]);
  setValue(work, 'LAVIN_KEK_FILE', name);
  const line = rotated.stdout.split('\n').find((text) => text.startsWith('KEK ')) ?? '';
  const count = Number(/: (\d+) secret/.exec(line)?.[1] ?? 0);
  return check(
    'secret-rotation',
    'secrets:rotate-kek re-wrapped the stored secrets',
    count >= 2,
    line,
  );
}

/** secret-rotation.md "Keycloak client secret" steps 1–2 for the worker's client; returns the old
 * value for the refusal check (passed by name, never printed). */
export function rotateClientSecret(work: string, extra: Env) {
  const old = String(stackEnv(work)['KEYCLOAK_WORKER_CLIENT_SECRET']);
  setValue(work, 'KEYCLOAK_WORKER_CLIENT_SECRET', randomBytes(24).toString('base64url'));
  applyRealm(stackEnv(work, extra));
  return old;
}

/**
 * An operator CLI as on the server, where an engine's port is published on 127.0.0.1: in the API
 * image, inside that engine container's network namespace (`org:install` → keycloak,
 * `events:replay` → nats). `names` pass values from the run's env by name.
 */
export function operatorCli(
  env: Env,
  input: { engine: string; names: string[]; command: string[] },
): Outcome {
  const id = must(env, `${input.engine} container`, ['ps', '-q', input.engine]).stdout.trim();
  const args = ['run', '--rm', '--network', `container:${id}`, '-e', 'POSTGRES_HOST=postgres'];
  for (const name of input.names) args.push('-e', name);
  const result = spawnSync('docker', [...args, 'lavin-api:offline', ...input.command], {
    env,
    encoding: 'utf8',
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** queue-backlog.md "DLQ" step 1, the runbook's own psql command. */
export function listDeadLetters(env: Env): Check {
  const sql =
    'SELECT consumer, left(error, 120) AS error, count(*) FROM evnt.dead_letter WHERE replayed_at IS NULL GROUP BY 1, 2 ORDER BY 3 DESC';
  const listed = must(env, 'DLQ list', [
    'exec',
    '-T',
    'postgres',
    'sh',
    '-c',
    `psql -U "$POSTGRES_USER" -d lavin -c "${sql}"`,
  ]);
  const row = listed.stdout.split('\n').find((line) => line.includes('cti-follow-up')) ?? '';
  const ok = row.includes('tenant has no board');
  return check(
    'queue-backlog',
    'DLQ listed by consumer and error',
    ok,
    row.replace(/\s+/g, ' ').trim(),
  );
}
