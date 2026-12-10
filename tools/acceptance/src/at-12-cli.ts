// `pnpm acceptance:at12` (T-333, T-411): AT-12 on a stack with no route out. Builds the API, worker,
// AI gateway and EVAL runner images, starts project `lavin-offline` (every network internal),
// migrates and seeds it, sets Corteza up, proves that an external curl inside the API container
// fails, then runs the scenario (with a golden-set EVAL run on the local model) in that container. The stack is removed afterwards unless `--keep` is given.
import { randomBytes } from 'node:crypto';
import { compose, must, runEnv, type Env } from './compose.ts';

const ENGINES = [
  'postgres',
  'valkey',
  'nats',
  'seaweedfs',
  'keycloak',
  'corteza',
  'flowable',
  'ollama',
];
const SERVICES = ['api', 'worker', 'ai-gateway', 'eval-service'];
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function startEngines(env: Env) {
  // Always a fresh stack: the seed writes fixed keys (board, prompt version).
  must(env, 'previous stack removal', ['down', '-v', '--remove-orphans']);
  must(env, 'image build', ['build', ...SERVICES], true);
  must(env, 'engines', ['up', '-d', '--wait', ...ENGINES], true);
  must(env, 'realm import', ['up', '-d', 'keycloak-config']);
  must(env, 'realm import', ['wait', 'keycloak-config']);
}

function setUpDatabase(env: Env) {
  const once = (step: string, command: string[]) =>
    must(env, step, ['run', '--rm', '--no-deps', '-e', 'LAVIN_DB_PASSWORD', 'api', ...command]);
  once('migrations', ['node', 'tools/db-migrate/src/cli.ts']);
  once('RBAC seed', ['node', 'packages/authz/src/seed-cli.ts']);
  once('tenant', ['node', 'tools/acceptance/src/at-12.ts', 'prepare']);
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

async function setUpCrm(env: Env) {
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

/** An external request from inside the running API container must fail (no egress). */
function egressProof(env: Env) {
  return ['https://tapi.bale.ai/', 'https://1.1.1.1/'].map((url) => {
    const curl = compose(env, ['exec', '-T', 'api', 'curl', '-sS', '--max-time', '10', url]);
    const error = curl.stderr.trim().split('\n').at(-1) ?? '';
    return { url, exit: curl.status, error, blocked: curl.status !== 0 };
  });
}

function scenario(env: Env) {
  const run = compose(env, [
    'exec',
    '-T',
    '-e',
    'LAVIN_DB_PASSWORD',
    '-e',
    'KEYCLOAK_ADMIN_USER',
    '-e',
    'KEYCLOAK_ADMIN_PASSWORD',
    'api',
    'node',
    'tools/acceptance/src/at-12.ts',
    'run',
  ]);
  for (const line of run.stdout.split('\n')) {
    if (line.startsWith('PASS') || line.startsWith('FAIL')) console.log(line);
  }
  if (run.status !== 0 && !run.stdout.includes('AT12_RESULT'))
    console.error(run.stderr.slice(-2000));
  return run.status === 0;
}

async function main(env: Env) {
  startEngines(env);
  setUpDatabase(env);
  const clientId = await setUpCrm(env);
  const running = { ...env, AT12_CORTEZA_CLIENT_ID: clientId };
  must(running, 'services', ['up', '-d', '--wait', ...SERVICES], true);
  const egress = egressProof(running);
  for (const item of egress) {
    console.log(
      `${item.blocked ? 'PASS' : 'FAIL'} curl ${item.url} in the API container — exit ${item.exit}: ${item.error}`,
    );
  }
  const passed = scenario(running) && egress.every((item) => item.blocked);
  console.log(passed ? 'AT-12: PASS' : 'AT-12: FAIL');
  return { passed, env: running };
}

const keep = process.argv.includes('--keep');
const env = runEnv(process.env);
let passed = false;
try {
  ({ passed } = await main(env));
} catch (error) {
  console.error(`AT-12 run stopped: ${(error as Error).message}`);
} finally {
  if (!passed) compose(env, ['logs', '--tail', '40', ...SERVICES], true);
  if (!keep) compose(env, ['down', '-v', '--remove-orphans']);
}
process.exitCode = passed ? 0 : 1;
