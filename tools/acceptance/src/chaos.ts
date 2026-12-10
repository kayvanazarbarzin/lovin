// `pnpm chaos:run` (T-418, KPI-09, NFR-011) inside the `lavin-chaos` project, in a one-off container
// of the API image beside the API. `prepare` writes the tenant (before `crm:setup`); `run` seeds the
// load world (T-415) and the chaos accounts, keeps the T-415 mix going at CHAOS_RATE req/s (20) and
// runs the three outages one after another. Stops and starts are done by the host: the driver asks
// with `CHAOS_DO <json>` lines and judges the effects itself. Prints `CHAOS_RESULT <json>`.
import { setTimeout as pause } from 'node:timers/promises';
import pg from 'pg';
import { runOutage, type Action, type OutageResult } from './chaos-outage.ts';
import { botApiOutage, finalChecks, mailOutage, pbxOutage } from './chaos-scenarios.ts';
import { seedChaos } from './chaos-seed.ts';
import { phases, trafficChecks } from './chaos-traffic.ts';
import { cardCycle } from './load-cards.ts';
import { drive, type Plan } from './load-drive.ts';
import { seedWorld } from './load-seed.ts';
import { ensureTenant, type Org } from './seed.ts';

const API = 'http://api:3001/api/v1';
const WARMUP_S = 30;
/** Traffic before the first outage: the baseline the outage windows are compared with. */
const BASELINE_S = 120;
/** Quiet time between outages, so one's recovery does not run into the next one's window. */
const SETTLE_S = 30;

function env(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const act = (action: Action) => console.log(`CHAOS_DO ${JSON.stringify(action)}`);

function planOf(org: Org, signal: AbortSignal): Plan {
  const columns = org.board.columns;
  return {
    api: API,
    rate: Number(process.env['CHAOS_RATE'] ?? 20),
    warmupSeconds: WARMUP_S,
    seconds: 4 * 3600, // ends when the outages are done (signal)
    board: {
      id: org.board.id,
      changes: String(columns['changes']),
      resubmitted: String(columns['resubmitted']),
    },
    signal,
  };
}

async function outagesUnderTraffic(probe: Parameters<typeof pbxOutage>[0]) {
  const results: OutageResult[] = [];
  for (const outage of [pbxOutage(probe, act), botApiOutage(probe), mailOutage(probe)]) {
    console.log(`CHAOS_PHASE ${outage.name}`);
    results.push(await runOutage(outage, act));
    await pause(SETTLE_S * 1000);
  }
  return results;
}

async function run(pool: pg.Pool) {
  const tenant = env('LAVIN_TENANT_ID');
  const { org, users, seeded } = await seedWorld(pool, { tenant, api: API });
  const probe = { pool, tenant, ids: await seedChaos(pool, tenant) };
  const awaiting = String(org.board.columns['awaiting']);
  const cards = cardCycle(pool, { tenant, id: org.board.id, awaiting }, seeded.instances);
  await cards.poll();
  const poller = setInterval(() => void cards.poll().catch(() => undefined), 250);
  const stop = new AbortController();
  const plan = planOf(org, stop.signal);
  const started = new Date();
  const traffic = drive(plan, users, cards);
  await pause((WARMUP_S + BASELINE_S) * 1000);
  const outages = await outagesUnderTraffic(probe).finally(() => stop.abort());
  const driven = await traffic;
  clearInterval(poller);
  const split = phases(driven.samples, outages);
  return {
    started: started.toISOString(),
    rate: plan.rate,
    users: users.length,
    achievedRate: driven.samples.length / driven.measuredSeconds,
    skipped: driven.skipped,
    phases: split,
    outages,
    traffic: trafficChecks(split),
    final: await finalChecks(probe),
  };
}

const pool = new pg.Pool({
  host: env('POSTGRES_HOST'),
  port: 5432,
  database: 'lavin',
  user: 'lavin_migrator',
  password: env('LAVIN_DB_PASSWORD'),
  max: 6,
});
try {
  if (process.argv[2] === 'prepare') {
    await ensureTenant(pool, env('LAVIN_TENANT_ID'));
    console.log('tenant ready');
  } else if (process.argv[2] === 'run') {
    console.log(`CHAOS_RESULT ${JSON.stringify(await run(pool))}`);
  } else {
    throw new Error('usage: node tools/acceptance/src/chaos.ts prepare|run');
  }
} finally {
  await pool.end();
}
