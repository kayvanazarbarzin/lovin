// `pnpm chaos:run` (T-418, KPI-09, NFR-011): three outages under traffic on a fresh compose project
// `lavin-chaos` (the AT-12 offline files + docker-compose.chaos.yml: core, CRM, BPM, obs, CTI and
// mail; no route out). Builds the images, starts and sets the project up as the load run does, runs
// the driver (chaos.ts) in a one-off container of the API image and does the stops, kills, starts
// and SIPp calls it asks for — nothing else. Writes the report to output/chaos/ (Markdown + JSON);
// the project is removed afterwards unless `--keep` is given. Nothing secret is printed.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import type { Action } from './chaos-outage.ts';
import { allChecks, renderChaosReport, type ChaosResult } from './chaos-report.ts';
import { compose, must, OFFLINE, runEnv, type Env, type Project } from './compose.ts';
import { setUpCrm, setUpDatabase } from './stack.ts';

const CHAOS: Project = {
  name: 'lavin-chaos',
  files: [...OFFLINE.files, 'infra/compose/docker-compose.chaos.yml'],
  profiles: ['core', 'crm', 'bpm', 'offline', 'obs', 'cti', 'mail', 'chaos'],
};
const ENGINES = ['postgres', 'valkey', 'nats', 'seaweedfs', 'keycloak', 'corteza', 'flowable'];
const SIDES = [
  'greenmail',
  'asterisk-a',
  'sipp',
  'bot-api',
  'otel-collector',
  'prometheus',
  'alertmanager',
];
const SERVICES = ['api', 'worker', 'cti-gateway'];
/** The only services a `CHAOS_DO` line may stop, kill or start. */
const TARGETS = new Set(['asterisk-a', 'bot-api', 'greenmail']);

async function startStack(env: Env) {
  must(env, 'previous stack removal', ['down', '-v', '--remove-orphans']);
  must(env, 'image build', ['build', 'api', 'worker', 'asterisk-a'], true);
  must(env, 'engines', ['up', '-d', '--wait', ...ENGINES], true);
  must(env, 'realm import', ['up', '-d', 'keycloak-config']);
  must(env, 'realm import', ['wait', 'keycloak-config']);
  setUpDatabase(env, 'tools/acceptance/src/chaos.ts');
  const running = { ...env, AT12_CORTEZA_CLIENT_ID: await setUpCrm(env) };
  must(running, 'side services', ['up', '-d', '--no-deps', '--wait', ...SIDES], true);
  must(running, 'services', ['up', '-d', '--wait', ...SERVICES], true);
  return running;
}

/** SIPp inbound calls to asterisk-a that hang up after `holdMs` (numbers checked: a shell runs it). */
function sippCalls(count: number, holdMs: number) {
  if (!Number.isInteger(count) || count < 1 || count > 10) throw new Error('bad call count');
  if (!Number.isInteger(holdMs) || holdMs < 0 || holdMs > 120_000) throw new Error('bad hold');
  const n = String(count);
  return `sipp asterisk-a:5060 -sf /sipp/inbound.xml -s 1000 -m ${n} -l ${n} -r ${n} -d ${holdMs} -nostdin -timeout 180s >/dev/null 2>&1`;
}

function perform(env: Env, action: Action) {
  console.log(`[chaos] ${JSON.stringify(action)} at ${new Date().toISOString()}`);
  if (action.action === 'calls') {
    must(env, 'SIPp calls', [
      'exec',
      '-T',
      '-d',
      'sipp',
      'sh',
      '-c',
      sippCalls(action.count, action.holdMs),
    ]);
    return;
  }
  if (!TARGETS.has(action.service)) throw new Error(`refused: ${action.action} ${action.service}`);
  must(env, `${action.action} ${action.service}`, [action.action, action.service]);
}

/** One output line of the driver: an action to do, the result, or progress to show. */
function handle(env: Env, line: string): ChaosResult | null {
  if (line.startsWith('CHAOS_RESULT '))
    return JSON.parse(line.slice('CHAOS_RESULT '.length)) as ChaosResult;
  if (line.startsWith('CHAOS_DO '))
    perform(env, JSON.parse(line.slice('CHAOS_DO '.length)) as Action);
  else if (line.trim()) console.log(line);
  return null;
}

function runDriver(env: Env) {
  const args = ['compose', 'run', '--rm', '--no-deps', '-T'];
  for (const name of [
    'LAVIN_DB_PASSWORD',
    'KEYCLOAK_ADMIN_USER',
    'KEYCLOAK_ADMIN_PASSWORD',
    'CTI_TEST_AMI_SECRET',
    'CHAOS_RATE',
  ])
    args.push('-e', name);
  args.push('api', 'node', 'tools/acceptance/src/chaos.ts', 'run');
  return new Promise<ChaosResult>((resolve, reject) => {
    const child = spawn('docker', args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
    let pending = '';
    let result: ChaosResult | null = null;
    let failure: Error | null = null;
    const take = (line: string) => {
      try {
        result = handle(env, line) ?? result;
      } catch (error) {
        failure ??= error as Error;
        child.kill();
      }
    };
    child.stdout.on('data', (chunk: Buffer) => {
      const lines = (pending + chunk.toString('utf8')).split('\n');
      pending = lines.pop() ?? '';
      lines.forEach(take);
    });
    child.on('exit', (code) => {
      take(pending);
      if (result && code === 0) resolve(result);
      else reject(failure ?? new Error(`chaos driver exit ${code}`));
    });
  });
}

async function main(base: Env) {
  const env = await startStack(base);
  const result = await runDriver(env);
  const report = renderChaosReport(result);
  await mkdir('output/chaos', { recursive: true });
  const stamp = result.started.replace(/[:.]/g, '-');
  await writeFile(`output/chaos/kpi-09-${stamp}.md`, report);
  await writeFile(`output/chaos/kpi-09-${stamp}.json`, JSON.stringify(result, null, 2));
  console.log(report);
  console.log(`report: output/chaos/kpi-09-${stamp}.md`);
  return allChecks(result).every((check) => check.ok);
}

const keep = process.argv.includes('--keep');
const env = runEnv(process.env, CHAOS);
// Per-run values when .env has none: the alert webhook's bearer token and the test PBX's AMI secret.
env['ALERT_WEBHOOK_TOKEN'] ||= randomBytes(32).toString('hex');
env['CTI_TEST_AMI_SECRET'] ||= randomBytes(18).toString('base64url');
let passed = false;
try {
  passed = await main(env);
} catch (error) {
  console.error(`chaos run stopped: ${(error as Error).message}`);
  compose(env, ['logs', '--tail', '40', 'worker', 'cti-gateway', 'alertmanager'], true);
} finally {
  if (!keep) compose(env, ['down', '-v', '--remove-orphans']);
}
process.exitCode = passed ? 0 : 1;
