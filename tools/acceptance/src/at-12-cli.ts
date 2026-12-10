// `pnpm acceptance:at12` (T-333, T-411): AT-12 on a stack with no route out. Builds the API, worker,
// AI gateway and EVAL runner images, starts project `lavin-offline` (every network internal),
// migrates and seeds it, sets Corteza up, proves that an external curl inside the API container
// fails, then runs the scenario (with a golden-set EVAL run on the local model) in that container. The stack is removed afterwards unless `--keep` is given.
import { compose, must, runEnv, type Env } from './compose.ts';
import { setUpCrm, setUpDatabase } from './stack.ts';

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

function startEngines(env: Env) {
  // Always a fresh stack: the seed writes fixed keys (board, prompt version).
  must(env, 'previous stack removal', ['down', '-v', '--remove-orphans']);
  must(env, 'image build', ['build', ...SERVICES], true);
  must(env, 'engines', ['up', '-d', '--wait', ...ENGINES], true);
  must(env, 'realm import', ['up', '-d', 'keycloak-config']);
  must(env, 'realm import', ['wait', 'keycloak-config']);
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
  setUpDatabase(env, 'tools/acceptance/src/at-12.ts');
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
