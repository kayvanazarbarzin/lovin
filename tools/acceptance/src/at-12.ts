// AT-12 inside the offline stack (T-333, EVAL part T-411), run in the API container. `prepare` writes the tenant
// (before `crm:setup` stores the Corteza secret); `run` seeds people and data, runs the scenario,
// prints one line per step and a final `AT12_RESULT <json>` line, and exits 1 when a step fails.
// Passwords and tokens stay in this process.
import pg from 'pg';
import { evalGoldenSet } from './eval-step.ts';
import { apiAs } from './http.ts';
import { adminToken, ensureTestClient, userToken } from './keycloak.ts';
import {
  baleReplyFails,
  contentApproval,
  crmEdits,
  localModel,
  step,
  type Step,
} from './scenario.ts';
import {
  activatePrompts,
  deployProcesses,
  ensureTenant,
  seedConversation,
  seedOrg,
  seedPerson,
  type Org,
  type Person,
} from './seed.ts';

const API = 'http://127.0.0.1:3001/api/v1';

function env(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function egress() {
  try {
    await fetch('https://tapi.bale.ai/', { signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause?.code;
    return `request to https://tapi.bale.ai failed (${cause ?? (error as Error).message})`;
  }
  throw new Error('https://tapi.bale.ai answered: the stack is not offline');
}

async function seedPeople(pool: pg.Pool, tenant: string, org: Org) {
  const admin = await adminToken(
    process.env['KEYCLOAK_ADMIN_USER'] ?? 'admin',
    env('KEYCLOAK_ADMIN_PASSWORD'),
  );
  await ensureTestClient(admin);
  const add = (key: string, role: string, teams: string[], unit = false) =>
    seedPerson(pool, admin, { tenant, org, key, role, teams, unit });
  return {
    seller: await add('seller', 'sales_manager', [org.salesTeam]),
    writer: await add('writer', 'marketing_manager', [], true),
    reviewer: await add('reviewer', 'marketing_manager', [], true),
    approver: await add('approver', 'brand_approver', [org.contentTeam], true),
    agent: await add('agent', 'support_agent', [org.supportTeam]),
    evaluator: await add('evaluator', 'ai_admin', []),
  };
}

async function run(pool: pg.Pool) {
  const tenant = env('LAVIN_TENANT_ID');
  const org = await seedOrg(pool, tenant);
  const deployed = await deployProcesses();
  await activatePrompts(pool, tenant);
  const who = await seedPeople(pool, tenant, org);
  const conversation = await seedConversation(pool, {
    tenant,
    team: org.supportTeam,
    assignee: who.agent.id,
  });
  const as = (person: Person) => apiAs(API, () => userToken(person.user));
  const content = {
    writer: as(who.writer),
    reviewer: as(who.reviewer),
    approver: as(who.approver),
  };
  const steps: Step[] = [
    await step('egress blocked (from the API container)', egress),
    await step('CRM edits (Corteza)', () => crmEdits(as(who.seller))),
    await step('content draft → review → approval (Flowable)', () => contentApproval(content, org)),
    await step('local-model chat (Ollama)', () => localModel(as(who.agent))),
    await step('EVAL golden set on the local model', () =>
      evalGoldenSet(as(who.evaluator), { pool, org }),
    ),
    await step('Bale reply ends failed with reason', () =>
      baleReplyFails(as(who.agent), pool, conversation),
    ),
  ];
  return { deployed, steps };
}

const pool = new pg.Pool({
  host: env('POSTGRES_HOST'),
  port: 5432,
  database: 'lavin',
  user: 'lavin_migrator',
  password: env('LAVIN_DB_PASSWORD'),
});
try {
  if (process.argv[2] === 'prepare') {
    await ensureTenant(pool, env('LAVIN_TENANT_ID'));
    console.log('tenant ready');
  } else if (process.argv[2] === 'run') {
    const result = await run(pool);
    for (const item of result.steps) {
      console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name} — ${item.detail}`);
    }
    console.log(`AT12_RESULT ${JSON.stringify(result)}`);
    process.exitCode = result.steps.every((item) => item.ok) ? 0 : 1;
  } else {
    throw new Error('usage: node tools/acceptance/src/at-12.ts prepare|run');
  }
} finally {
  await pool.end();
}
