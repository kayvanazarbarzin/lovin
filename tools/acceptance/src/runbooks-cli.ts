// `pnpm acceptance:runbooks` (T-419): follows the runbooks' remaining steps on a fresh compose project
// `lavin-runbooks` (the AT-12 offline files + docker-compose.runbooks.yml: core, CRM, BPM; no route
// out, no published ports), with the `.env` and KEK that `pnpm setup:env` writes into a temporary
// folder — the repository's `.env`, KEK and `lavin` stack are not read or touched. Install and
// upgrade, KEK and client-secret rotation, break-glass with OTP, AI rollback and a DLQ replay. The
// report goes to output/runbooks/; the project and the folder are removed unless `--keep`.
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compose, must, type Env } from './compose.ts';
import { check, type Check, type StepResult } from './runbooks-check.ts';
import {
  applyRealm,
  listDeadLetters,
  operatorCli,
  rotateClientSecret,
  rotateKek,
  setValue,
  stackEnv,
  upgradeDrill,
} from './runbooks-host.ts';
import { setUpCrm, setUpDatabase } from './stack.ts';

const ENGINES = ['postgres', 'valkey', 'nats', 'seaweedfs', 'keycloak', 'corteza', 'flowable'];
/** What a drill step may read from the run's env; passed by name (`-e NAME`), never as a value. */
const STEP_ENV = [
  'LAVIN_DB_PASSWORD',
  'KEYCLOAK_ADMIN_USER',
  'KEYCLOAK_ADMIN_PASSWORD',
  'KEYCLOAK_WEB_CLIENT_SECRET',
  'KEYCLOAK_WORKER_CLIENT_SECRET',
  'KEYCLOAK_BREAKGLASS_PASSWORD',
  'LAVIN_WEB_URL',
  'RUNBOOKS_USER_PASSWORD',
  'RUNBOOKS_OLD_SECRET',
  'RUNBOOKS_BREAKGLASS_NEW',
  'RUNBOOKS_BREAKGLASS_OLD',
];
const password = () => `${randomBytes(18).toString('base64url')}Aa1!`;

interface Run {
  work: string;
  /** Run-only values beside the `.env` (CRM client id, drill passwords). */
  extra: Env;
  checks: Check[];
}
const envOf = (run: Run) => stackEnv(run.work, run.extra);

/** One drill step in a one-off API container; its checks join the run's. */
function step(run: Run, name: string): StepResult {
  const args = ['run', '--rm', '--no-deps', '-T'];
  for (const variable of STEP_ENV) args.push('-e', variable);
  const command = ['node', 'tools/acceptance/src/runbooks.ts', name];
  const outcome = compose(envOf(run), [...args, 'api', ...command]);
  const line = outcome.stdout.split('\n').find((text) => text.startsWith('RUNBOOK_STEP '));
  if (outcome.status !== 0 || !line) {
    throw new Error(`step ${name} (exit ${outcome.status}): ${outcome.stderr.slice(-800)}`);
  }
  const result = JSON.parse(line.slice('RUNBOOK_STEP '.length)) as StepResult;
  run.checks.push(...result.checks);
  return result;
}

/** install-upgrade.md steps 4–6 and 8 with the upgraded `.env`. */
async function startStack(run: Run) {
  const env = envOf(run);
  must(env, 'previous stack removal', ['down', '-v', '--remove-orphans']);
  must(env, 'image build', ['build', 'api', 'worker'], true);
  must(env, 'engines', ['up', '-d', '--wait', ...ENGINES], true);
  applyRealm(env);
  setUpDatabase(env, 'tools/acceptance/src/runbooks.ts');
  run.extra['AT12_CORTEZA_CLIENT_ID'] = await setUpCrm(env);
  must(envOf(run), 'services', ['up', '-d', '--wait', 'api', 'worker'], true);
  const names = ['KEYCLOAK_ADMIN_USER', 'KEYCLOAK_ADMIN_PASSWORD', 'LAVIN_TENANT_ID'];
  const installed = operatorCli(envOf(run), {
    engine: 'keycloak',
    names: [...names, 'LAVIN_APP_DB_PASSWORD'],
    command: ['node', 'apps/api/src/org-cli.ts', 'install'],
  });
  const said = (installed.stdout + installed.stderr).trim();
  const ok = installed.status === 0 && said.includes('Organization installed');
  run.checks.push(check('install-upgrade', 'stack up; org:install bound break-glass', ok, said));
}

type Secret = { name: string; fingerprint: string; rotated_at: string };

/** secret-rotation.md "KEK": stored secrets keep working, every fingerprint changes. */
function kekDrill(run: Run) {
  const before = (step(run, 'secrets-before').data?.['items'] ?? []) as Secret[];
  run.checks.push(rotateKek(run.work, run.extra));
  must(envOf(run), 'start API and worker', ['up', '-d', '--wait', 'api', 'worker'], true);
  const after = step(run, 'secrets-after').data ?? {};
  const items = (after['items'] ?? []) as Secret[];
  const changed = before.filter((old) =>
    items.some((now) => now.name === old.name && now.fingerprint !== old.fingerprint),
  );
  const sameTime = before.every((old) =>
    items.some((now) => now.name === old.name && now.rotated_at === old.rotated_at),
  );
  const detail = `${changed.length}/${before.length} fingerprints changed; rotation time ${sameTime ? 'unchanged' : 'changed'}; audit ${String(after['kekAudits'])}`;
  const ok = changed.length === before.length && before.length > 0 && after['kekAudits'] === 1;
  run.checks.push(
    check('secret-rotation', 'after the restart: new fingerprints, audit row', ok, detail),
  );
}

/** break-glass.md: sign-in with OTP, then "after use" (new password, also into `.env`). */
function breakGlassDrill(run: Run) {
  run.extra['RUNBOOKS_BREAKGLASS_NEW'] = password();
  step(run, 'breakglass');
  run.extra['RUNBOOKS_BREAKGLASS_OLD'] = String(envOf(run)['KEYCLOAK_BREAKGLASS_PASSWORD']);
  setValue(run.work, 'KEYCLOAK_BREAKGLASS_PASSWORD', run.extra['RUNBOOKS_BREAKGLASS_NEW']);
}

/** secret-rotation.md "Keycloak client secret" for the worker; its realm import is the `stack:up`
 * after which break-glass.md expects the new password and the OTP to be kept. */
function clientSecretDrill(run: Run) {
  const since = new Date().toISOString();
  run.extra['RUNBOOKS_OLD_SECRET'] = rotateClientSecret(run.work, run.extra);
  step(run, 'client-secret');
  must(envOf(run), 'worker restart', ['up', '-d', '--wait', 'worker'], true);
  const logs = compose(envOf(run), ['logs', '--since', since, 'worker']);
  const refused = (logs.stdout + logs.stderr).includes('unauthorized_client');
  const detail = refused
    ? 'unauthorized_client in the worker log'
    : 'healthy, no unauthorized_client';
  run.checks.push(
    check('secret-rotation', 'worker restarted with the new secret', !refused, detail),
  );
}

/** queue-backlog.md "DLQ": diagnose, fix the cause, replay, check. */
function deadLetterDrill(run: Run) {
  step(run, 'dlq-break');
  run.checks.push(listDeadLetters(envOf(run)));
  step(run, 'dlq-fix');
  const replayed = operatorCli(envOf(run), {
    engine: 'nats',
    names: ['LAVIN_APP_DB_PASSWORD', 'NATS_PASSWORD'],
    command: ['node', 'packages/events/src/cli.ts', 'dead-letters', 'cti-follow-up'],
  });
  const said = (replayed.stdout + replayed.stderr).trim();
  const ok = replayed.status === 0 && said.includes('Re-published 1 dead letters');
  run.checks.push(check('queue-backlog', 'events:replay dead-letters cti-follow-up', ok, said));
  step(run, 'dlq-check');
}

/** Runs every drill; one that throws is recorded as a failed check and the next one still runs. */
async function drills(run: Run) {
  run.checks.push(...upgradeDrill(run.work));
  if (!run.checks.every((item) => item.ok)) return;
  await startStack(run);
  step(run, 'seed');
  const all: [string, (run: Run) => void][] = [
    ['secret-rotation', kekDrill],
    ['break-glass', breakGlassDrill],
    ['secret-rotation', clientSecretDrill],
    ['break-glass', (it) => step(it, 'breakglass-kept')],
    ['ai-rollback', (it) => step(it, 'ai')],
    ['queue-backlog', deadLetterDrill],
  ];
  for (const [runbook, drill] of all) {
    try {
      drill(run);
    } catch (error) {
      run.checks.push(check(runbook, 'drill stopped', false, (error as Error).message));
    }
  }
}

function report(run: Run, started: Date) {
  const rows = run.checks.map(
    (item) =>
      `| ${item.runbook} | ${item.name} | ${item.ok ? 'PASS' : 'FAIL'} | ${item.detail.replace(/\|/g, '/')} |`,
  );
  const passed = run.checks.filter((item) => item.ok).length;
  return [
    `# Runbook drills (T-419) — ${started.toISOString()}`,
    '',
    `Project \`lavin-runbooks\`, \`.env\` from \`pnpm setup:env\` in a temporary folder. ${passed}/${run.checks.length} checks passed.`,
    '',
    '| Runbook | Check | Result | Seen |',
    '|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}

const keep = process.argv.includes('--keep');
const started = new Date();
const run: Run = {
  work: await mkdtemp(join(tmpdir(), 'lavin-runbooks-')),
  extra: { RUNBOOKS_USER_PASSWORD: password() },
  checks: [],
};
try {
  await drills(run);
} catch (error) {
  run.checks.push(check('runbooks', 'run stopped', false, (error as Error).message));
} finally {
  if (keep) console.log(`kept: project lavin-runbooks and ${run.work}`);
  else {
    // Without a complete `.env` (setup:env failed) no container was started.
    const env = (() => {
      try {
        return envOf(run);
      } catch {
        return null;
      }
    })();
    if (env) compose(env, ['down', '-v', '--remove-orphans']);
    await rm(run.work, { recursive: true, force: true });
  }
}
const text = report(run, started);
await mkdir('output/runbooks', { recursive: true });
const stamp = started.toISOString().replace(/[:.]/g, '-');
await writeFile(`output/runbooks/runbooks-${stamp}.md`, text);
console.log(text);
console.log(`report: output/runbooks/runbooks-${stamp}.md`);
process.exitCode = run.checks.length > 0 && run.checks.every((item) => item.ok) ? 0 : 1;
