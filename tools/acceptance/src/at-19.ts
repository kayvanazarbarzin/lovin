// AT-19 inside a stack (T-414), run in the API container as the migrator. `prepare` writes the
// tenant; `seed` (source) adds people and data and turns backups on; `after` (source, once the base
// backup exists) writes a second lead; `check` (restored stack) proves the restore. Each ends with
// one line for the runner: `AT19_SEED|AT19_AFTER|AT19_RESULT <json>`. The seed line carries the
// test users' passwords (this throwaway realm only): the runner keeps it to itself.
import { randomUUID } from 'node:crypto';
import { BACKUP_RETENTION_KEY, BACKUP_SCHEDULE_KEY, BACKUP_TARGET_KEY } from '@lavin/settings';
import pg from 'pg';
import {
  as,
  attach,
  createLead,
  crmReads,
  download,
  reviewTask,
  settings,
  signIn,
  TARGET,
  workflowMovesOn,
  type Seed,
} from './at-19-steps.ts';
import { adminToken, ensureTestClient } from './keycloak.ts';
import { step } from './scenario.ts';
import { deployProcesses, ensureTenant, seedOrg, seedPerson } from './seed.ts';

function env(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** Backups on (a full set at once, then daily), into folder TARGET: as a second approver would. */
async function turnBackupsOn(pool: pg.Pool) {
  const values = {
    [BACKUP_SCHEDULE_KEY]: { enabled: true, interval_minutes: 1440, full_every: 7 },
    [BACKUP_RETENTION_KEY]: { full_backups: 2, file_snapshots: 7 },
    [BACKUP_TARGET_KEY]: TARGET,
  };
  for (const [key, value] of Object.entries(values)) {
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
       VALUES ($1, NULL, 'prod', $2, 1, 'active', $3)`,
      [key, JSON.stringify(value), randomUUID()],
    );
  }
}

async function seed(pool: pg.Pool): Promise<Seed> {
  const tenant = env('LAVIN_TENANT_ID');
  const org = await seedOrg(pool, tenant);
  await deployProcesses();
  const admin = await adminToken(
    process.env['KEYCLOAK_ADMIN_USER'] ?? 'admin',
    env('KEYCLOAK_ADMIN_PASSWORD'),
  );
  await ensureTestClient(admin);
  const add = (key: string, role: string, teams: string[], unit = false) =>
    seedPerson(pool, admin, { tenant, org, key, role, teams, unit });
  const people = {
    admin: await add('admin', 'system_admin', []),
    seller: await add('seller', 'sales_manager', [org.salesTeam]),
    writer: await add('writer', 'marketing_manager', [], true),
    reviewer: await add('reviewer', 'marketing_manager', [], true),
    approver: await add('approver', 'brand_approver', [org.contentTeam], true),
  };
  const lead = await createLead(as(people.seller), 'مشتری پیش از پشتیبان‌گیری');
  const { draft, card } = await reviewTask(people, org);
  const attachment = await attach(as(people.reviewer), card);
  await turnBackupsOn(pool);
  return { org, people, leads: [lead], draft, card, attachment };
}

async function check(seedData: Seed) {
  return [
    await step('SSO sign-in (Keycloak database restored)', () => signIn(seedData)),
    await step('CRM data (Corteza) and secrets (KEK supplied)', () => crmReads(seedData)),
    await step('config: backup settings and run log', () => settings(seedData)),
    await step('file download (object store)', () => download(seedData)),
    await step('workflow instance continues (Flowable)', () => workflowMovesOn(seedData)),
  ];
}

const pool = new pg.Pool({
  host: env('POSTGRES_HOST'),
  port: 5432,
  database: 'lavin',
  user: 'lavin_migrator',
  password: env('LAVIN_DB_PASSWORD'),
});
try {
  const command = process.argv[2];
  if (command === 'prepare') {
    await ensureTenant(pool, env('LAVIN_TENANT_ID'));
    console.log('tenant ready');
  } else if (command === 'seed') {
    console.log(`AT19_SEED ${JSON.stringify(await seed(pool))}`);
  } else if (command === 'after') {
    const seller = (JSON.parse(env('AT19_SEED')) as Seed).people.seller;
    const lead = await createLead(as(seller), 'مشتری پس از پشتیبان‌گیری (فقط در WAL)');
    console.log(`AT19_AFTER ${JSON.stringify({ lead })}`);
  } else if (command === 'check') {
    const steps = await check(JSON.parse(env('AT19_SEED')) as Seed);
    for (const item of steps)
      console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name} — ${item.detail}`);
    console.log(`AT19_RESULT ${JSON.stringify(steps)}`);
    process.exitCode = steps.every((item) => item.ok) ? 0 : 1;
  } else {
    throw new Error('usage: node tools/acceptance/src/at-19.ts prepare|seed|after|check');
  }
} finally {
  await pool.end();
}
