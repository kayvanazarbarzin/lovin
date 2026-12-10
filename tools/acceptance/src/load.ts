// NFR-004 load run (T-415) inside the `lavin-load` project, in a one-off container of the API
// image beside (not inside) the API. `prepare` writes the tenant (before `crm:setup`); `run` seeds
// the users and data, sends the mix for warm-up + measured seconds and prints `LOAD_RESULT <json>`.
// Rate and durations: LOAD_RATE (50 req/s), LOAD_WARMUP_S (30), LOAD_SECONDS (300).
import pg from 'pg';
import { cardCycle } from './load-cards.ts';
import { drive } from './load-drive.ts';
import { figures, summarize, USERS } from './load-mix.ts';
import {
  logIn,
  seedConversations,
  seedDrafts,
  seedLeads,
  seedUsers,
  setReworkForm,
} from './load-seed.ts';
import { deployProcesses, ensureTenant, seedOrg, type Org } from './seed.ts';

const API = 'http://api:3001/api/v1';
const LEADS_PER_AGENT = 3;
const DRAFTS = 60;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function env(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
const number = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

async function seed(pool: pg.Pool, tenant: string) {
  const org = await seedOrg(pool, tenant);
  await deployProcesses();
  await setReworkForm(pool, tenant);
  const { writer, users } = await seedUsers(pool, tenant, org);
  await logIn([writer, ...users]);
  const agents = users.filter((user) => user.group === 'agent');
  const leads = await seedLeads(API, agents, LEADS_PER_AGENT);
  await seedConversations(pool, { tenant, team: org.salesTeam, agents });
  const instances = await seedDrafts(pool, {
    api: API,
    writer: writer.token,
    brand: org.brand,
    count: DRAFTS,
  });
  return {
    org,
    users,
    seeded: { leads, conversations: agents.length, drafts: instances.length, instances },
  };
}

function planOf(org: Org) {
  const columns = org.board.columns;
  return {
    api: API,
    rate: number('LOAD_RATE', 50),
    warmupSeconds: number('LOAD_WARMUP_S', 30),
    seconds: number('LOAD_SECONDS', 300),
    board: {
      id: org.board.id,
      changes: String(columns['changes']),
      resubmitted: String(columns['resubmitted']),
    },
  };
}

async function run(pool: pg.Pool) {
  const tenant = env('LAVIN_TENANT_ID');
  const seedStarted = Date.now();
  const { org, users, seeded } = await seed(pool, tenant);
  const awaiting = String(org.board.columns['awaiting']);
  const cards = cardCycle(pool, { tenant, id: org.board.id, awaiting }, seeded.instances);
  await cards.poll();
  const poller = setInterval(() => void cards.poll().catch(() => undefined), 250);
  const plan = planOf(org);
  const started = new Date();
  console.log('LOAD_PHASE drive'); // the host samples container usage from here
  const driven = await drive(plan, users, cards);
  await pause(10_000); // the cards of the last moves
  await cards.poll();
  clearInterval(poller);
  const { rate, warmupSeconds, seconds } = plan;
  return {
    plan: { rate, warmupSeconds, seconds, users: USERS },
    seeded: { leads: seeded.leads, conversations: seeded.conversations, drafts: seeded.drafts },
    seedSeconds: Math.round((started.getTime() - seedStarted) / 1000),
    started: started.toISOString(),
    issued: driven.issued,
    skipped: driven.skipped,
    measuredSeconds: driven.measuredSeconds,
    achievedRate: driven.samples.length / driven.measuredSeconds,
    summary: summarize(driven.samples),
    kpi03: figures(cards.kpi.map((ms) => ({ ms, status: 200 }))),
  };
}

const pool = new pg.Pool({
  host: env('POSTGRES_HOST'),
  port: 5432,
  database: 'lavin',
  user: 'lavin_migrator',
  password: env('LAVIN_DB_PASSWORD'),
  max: 4,
});
try {
  if (process.argv[2] === 'prepare') {
    await ensureTenant(pool, env('LAVIN_TENANT_ID'));
    console.log('tenant ready');
  } else if (process.argv[2] === 'run') {
    console.log(`LOAD_RESULT ${JSON.stringify(await run(pool))}`);
  } else {
    throw new Error('usage: node tools/acceptance/src/load.ts prepare|run');
  }
} finally {
  await pool.end();
}
