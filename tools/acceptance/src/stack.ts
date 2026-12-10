// Setting a fresh acceptance stack up (T-333, shared with AT-19 in T-414): migrations, the RBAC
// seed and the tenant (the scenario's `prepare`) as one-off API containers, then Corteza's service
// account (`crm:setup` in a worker container). Nothing secret is printed.
import { randomBytes } from 'node:crypto';
import { compose, must, type Env } from './compose.ts';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `scenario` is the scenario script whose `prepare` writes the tenant. */
export function setUpDatabase(env: Env, scenario: string) {
  const once = (step: string, command: string[]) =>
    must(env, step, ['run', '--rm', '--no-deps', '-e', 'LAVIN_DB_PASSWORD', 'api', ...command]);
  once('migrations', ['node', 'tools/db-migrate/src/cli.ts']);
  once('RBAC seed', ['node', 'packages/authz/src/seed-cli.ts']);
  once('tenant', ['node', scenario, 'prepare']);
}

/** A Corteza super-admin and a short JWT from its CLI (Corteza migrates its DB on first start). */
async function cortezaAdminToken(env: Env) {
  const email = 'lavin-service@lavin.test';
  const cli = (args: string[]) =>
    compose(env, ['exec', '-T', 'corteza', './bin/corteza-server', ...args]);
  const password = `${randomBytes(16).toString('hex')}Aa1!`;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const added = cli(['users', 'add', email, '--password', password]);
    if (added.status === 0 || /email not unique/i.test(added.stdout + added.stderr)) break;
    if (attempt === 59) throw new Error('Corteza did not start');
    await pause(5000);
  }
  // A kept stack (`--keep`) already has the user and the role: Corteza answers "not unique".
  const role = cli(['roles', 'useradd', 'super-admin', email]);
  if (role.status !== 0 && !/not unique/i.test(role.stdout + role.stderr)) {
    throw new Error('Corteza role assignment failed');
  }
  const minted = cli(['auth', 'jwt', email, '--duration', '1h']);
  // The CLI writes the token to stderr.
  const token = /eyJ[\w-]+\.[\w-]+\.[\w-]+/.exec(minted.stdout + minted.stderr)?.[0];
  if (!token) throw new Error('no JWT from corteza-server auth jwt');
  return token;
}

/** Corteza's service account for the API and worker; returns its client id. */
export async function setUpCrm(env: Env) {
  const withToken = { ...env, CORTEZA_ADMIN_TOKEN: await cortezaAdminToken(env) };
  const setup = must(withToken, 'crm:setup', [
    'run',
    '--rm',
    '--no-deps',
    '-e',
    'CORTEZA_ADMIN_TOKEN',
    'worker',
    'node',
    'apps/worker/src/crm-setup-cli.ts',
  ]);
  const clientId = /CORTEZA_CLIENT_ID=(\d+)/.exec(setup.stdout)?.[1];
  if (!clientId) throw new Error('crm:setup printed no CORTEZA_CLIENT_ID');
  return clientId;
}
