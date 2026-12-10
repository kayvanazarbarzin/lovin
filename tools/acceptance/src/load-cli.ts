// `pnpm load:run` (T-415, NFR-004, KPI-03): 200 users at 50 req/s against a fresh compose project
// `lavin-load` (the AT-12 offline files with core, CRM and BPM; no AI, no route out). Builds the API
// and worker images, starts and sets the project up as AT-12 does, runs the generator in a one-off
// container of the API image, samples `docker stats` meanwhile and writes the report to
// output/load/ (Markdown + JSON). The project is removed afterwards unless `--keep` is given.
import { execFile, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';
import { promisify } from 'node:util';
import { compose, must, OFFLINE, runEnv, type Env, type Project } from './compose.ts';
import { renderReport, type LoadResult, type Server, type Usage } from './load-report.ts';
import { setUpCrm, setUpDatabase } from './stack.ts';

const LOAD: Project = {
  ...OFFLINE,
  name: 'lavin-load',
  profiles: ['core', 'crm', 'bpm', 'offline'],
};
const ENGINES = ['postgres', 'valkey', 'nats', 'seaweedfs', 'keycloak', 'corteza', 'flowable'];
const SERVICES = ['api', 'worker'];
const run = promisify(execFile);

async function startStack(env: Env) {
  must(env, 'previous stack removal', ['down', '-v', '--remove-orphans']);
  must(env, 'image build', ['build', ...SERVICES], true);
  must(env, 'engines', ['up', '-d', '--wait', ...ENGINES], true);
  must(env, 'realm import', ['up', '-d', 'keycloak-config']);
  must(env, 'realm import', ['wait', 'keycloak-config']);
  setUpDatabase(env, 'tools/acceptance/src/load.ts');
  const running = { ...env, AT12_CORTEZA_CLIENT_ID: await setUpCrm(env) };
  must(running, 'services', ['up', '-d', '--wait', ...SERVICES], true);
  return running;
}

const percent = (text: string) => Number.parseFloat(text.replace('%', '')) || 0;
function mebibytes(text: string) {
  const match = /([\d.]+)\s*([KMG]i?B)/.exec(text.split('/')[0] ?? '');
  const factor: Record<string, number> = {
    KiB: 1 / 1024,
    KB: 1 / 1024,
    MiB: 1,
    MB: 1,
    GiB: 1024,
    GB: 1024,
  };
  return match ? Number(match[1]) * (factor[match[2] ?? ''] ?? 1) : 0;
}

/** `docker stats` of the project's containers every 10 s until `stop` (from the measured phase). */
function sampleUsage(project: string) {
  const seen = new Map<string, { cpu: number[]; mem: number }>();
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      const { stdout } = await run('docker', [
        'stats',
        '--no-stream',
        '--format',
        '{{json .}}',
      ]).catch(() => ({ stdout: '' }));
      for (const line of stdout.split('\n').filter(Boolean)) {
        const item = JSON.parse(line) as { Name: string; CPUPerc: string; MemUsage: string };
        if (!item.Name.startsWith(`${project}-`)) continue;
        const entry = seen.get(item.Name) ?? { cpu: [], mem: 0 };
        entry.cpu.push(percent(item.CPUPerc));
        entry.mem = Math.max(entry.mem, mebibytes(item.MemUsage));
        seen.set(item.Name, entry);
      }
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
  })();
  return async (): Promise<Usage[]> => {
    stopped = true;
    await loop;
    return [...seen].map(([name, entry]) => ({
      container: name.slice(project.length + 1),
      cpuPeak: Math.max(...entry.cpu),
      cpuMean: entry.cpu.reduce((sum, value) => sum + value, 0) / entry.cpu.length,
      memPeakMiB: entry.mem,
    }));
  };
}

async function server(): Promise<Server> {
  const { stdout } = await run('docker', ['info', '--format', '{{json .}}']);
  const info = JSON.parse(stdout) as { NCPU: number; MemTotal: number; OperatingSystem: string };
  const cpu = cpus();
  return {
    host: `${cpu[0]?.model.trim() ?? 'unknown CPU'} × ${cpu.length} threads, ${(totalmem() / 2 ** 30).toFixed(0)} GiB RAM`,
    dockerCpus: info.NCPU,
    dockerMemGiB: info.MemTotal / 2 ** 30,
    os: info.OperatingSystem,
  };
}

/** The generator in its own container; its progress goes to the console, the result is parsed. */
function generate(env: Env, onDrive: () => void) {
  const args = ['compose', 'run', '--rm', '--no-deps', '-e', 'LAVIN_DB_PASSWORD'];
  for (const name of [
    'KEYCLOAK_ADMIN_USER',
    'KEYCLOAK_ADMIN_PASSWORD',
    'LOAD_RATE',
    'LOAD_WARMUP_S',
    'LOAD_SECONDS',
  ])
    args.push('-e', name);
  args.push('api', 'node', 'tools/acceptance/src/load.ts', 'run');
  return new Promise<LoadResult>((resolve, reject) => {
    const child = spawn('docker', args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (text.includes('LOAD_PHASE drive')) onDrive();
      output += text;
    });
    child.on('exit', (code) => {
      const line = output.split('\n').find((item) => item.startsWith('LOAD_RESULT '));
      if (code === 0 && line) resolve(JSON.parse(line.slice('LOAD_RESULT '.length)) as LoadResult);
      else reject(new Error(`load generator exit ${code}: ${output.slice(-1500)}`));
    });
  });
}

async function main(base: Env) {
  const env = await startStack(base);
  let stop: (() => Promise<Usage[]>) | null = null;
  const result = await generate(env, () => (stop ??= sampleUsage(LOAD.name)));
  const usage = stop ? await (stop as () => Promise<Usage[]>)() : [];
  const report = renderReport({ result, usage, server: await server() });
  await mkdir('output/load', { recursive: true });
  const stamp = result.started.replace(/[:.]/g, '-');
  await writeFile(`output/load/nfr-004-${stamp}.md`, report);
  await writeFile(`output/load/nfr-004-${stamp}.json`, JSON.stringify(result, null, 2));
  console.log(report);
  console.log(`report: output/load/nfr-004-${stamp}.md`);
  return { env, passed: report.startsWith('# NFR-004 load run — PASS') };
}

const keep = process.argv.includes('--keep');
const env = runEnv(process.env, LOAD);
let passed = false;
try {
  ({ passed } = await main(env));
} catch (error) {
  console.error(`load run stopped: ${(error as Error).message}`);
  compose(env, ['logs', '--tail', '40', ...SERVICES], true);
} finally {
  if (!keep) compose(env, ['down', '-v', '--remove-orphans']);
}
process.exitCode = passed ? 0 : 1;
