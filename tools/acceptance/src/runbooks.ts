// `pnpm acceptance:runbooks` (T-419) inside the `lavin-runbooks` project, in a one-off container of
// the API image: one drill step per run (`node tools/acceptance/src/runbooks.ts <step>`), so the
// host can stop, re-key and restart services between steps as the runbooks say. Passwords reach
// it from the host's environment (`-e`); a step prints `RUNBOOK_STEP <json>`: its checks and the
// non-secret facts (fingerprints, ids, counts) the host compares across steps.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { form, send } from './http.ts';
import { adminToken, ensureTestClient } from './keycloak.ts';
import { check, type StepResult } from './runbooks-check.ts';
import { aiRollback, as, breakGlass, breakGlassKept, env, seedPrompts } from './runbooks-drills.ts';
import { deadLetterCheck, deadLetterFix, failingEvent } from './runbooks-queue.ts';
import { ensureTenant, seedOrg, seedPerson } from './seed.ts';

const TOKEN_URL = 'http://keycloak:8080/realms/lavin/protocol/openid-connect/token';
/** The drill's people (`rb-<key>`): the role each runbook names. */
const PEOPLE = { super: 'super_admin', security: 'security_admin', ai: 'ai_admin' } as const;

async function seed(pool: pg.Pool): Promise<StepResult> {
  const tenant = env('LAVIN_TENANT_ID');
  const admin = await adminToken(env('KEYCLOAK_ADMIN_USER'), env('KEYCLOAK_ADMIN_PASSWORD'));
  await ensureTestClient(admin);
  const org = await seedOrg(pool, tenant);
  const password = env('RUNBOOKS_USER_PASSWORD');
  for (const [key, role] of Object.entries(PEOPLE)) {
    const login = { username: `rb-${key}`, password };
    await seedPerson(pool, admin, { tenant, org, role, key, teams: [], unit: false, login });
  }
  await seedPrompts(pool, tenant);
  const roles = Object.values(PEOPLE).join(', ');
  return { checks: [check('install-upgrade', 'drill people and data seeded', true, roles)] };
}

interface SecretItem {
  name: string;
  fingerprint: string;
  rotated_at: string;
}

/** `/admin/secrets` and a CRM write + read (Corteza is reached with the stored client secret). */
async function secrets(pool: pg.Pool, store: boolean): Promise<StepResult> {
  const api = as('super');
  if (store) {
    // A second stored secret beside the CRM one, written as the runbook's admin page does.
    const value = randomBytes(24).toString('base64url');
    const put = await api('PUT', '/admin/secrets/drill.example', { body: { value } });
    if (put.status !== 200) throw new Error(`PUT /admin/secrets: ${put.status}`);
  }
  const listed = await api<{ items: SecretItem[] }>('GET', '/admin/secrets');
  const lead = await api<{ id: string }>('POST', '/leads', {
    body: { source: 'manual', full_name: 'آزمون دستورالعمل', phone: '+989121110000' },
  });
  const read = lead.status === 201 ? await api('GET', `/leads/${lead.body.id}`) : lead;
  const { rows } = await pool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM logs.audit_event WHERE action = 'admin.kek.rotated'",
  );
  const crm = `POST /leads ${lead.status}, GET /leads/:id ${read.status}`;
  const items = listed.body.items ?? [];
  return {
    checks: [
      check('secret-rotation', 'stored secrets listed', items.length >= 2, `${items.length}`),
      check('secret-rotation', 'CRM works with the stored secret', read.status === 200, crm),
    ],
    data: { items, kekAudits: rows[0]?.count ?? 0 },
  };
}

/** Client credentials for lavin-worker with the old and the new secret. */
async function clientSecret(): Promise<StepResult> {
  const grant = (secret: string) =>
    send<{ access_token?: string; error?: string }>(
      TOKEN_URL,
      form({ grant_type: 'client_credentials', client_id: 'lavin-worker', client_secret: secret }),
    );
  const old = await grant(env('RUNBOOKS_OLD_SECRET'));
  const fresh = await grant(env('KEYCLOAK_WORKER_CLIENT_SECRET'));
  const refused = !old.body.access_token && old.body.error === 'unauthorized_client';
  return {
    checks: [
      check(
        'secret-rotation',
        'old client secret refused',
        refused,
        `${old.status} ${old.body.error}`,
      ),
      check(
        'secret-rotation',
        'new client secret gets a token',
        !!fresh.body.access_token,
        `${fresh.status}`,
      ),
    ],
  };
}

const STEPS: Record<string, (pool: pg.Pool) => Promise<StepResult>> = {
  seed,
  'secrets-before': (pool) => secrets(pool, true),
  'secrets-after': (pool) => secrets(pool, false),
  'client-secret': () => clientSecret(),
  breakglass: () => breakGlass(),
  'breakglass-kept': () => breakGlassKept(),
  ai: (pool) => aiRollback(pool),
  'dlq-break': (pool) => failingEvent(pool),
  'dlq-fix': (pool) => deadLetterFix(pool),
  'dlq-check': (pool) => deadLetterCheck(pool),
};

const name = process.argv[2] ?? '';
const pool = new pg.Pool({
  host: env('POSTGRES_HOST'),
  port: 5432,
  database: 'lavin',
  user: 'lavin_migrator',
  password: env('LAVIN_DB_PASSWORD'),
  max: 2,
});
try {
  if (name === 'prepare') {
    await ensureTenant(pool, env('LAVIN_TENANT_ID'));
    console.log('tenant ready');
  } else {
    const run = STEPS[name];
    if (!run) throw new Error(`usage: runbooks.ts prepare|${Object.keys(STEPS).join('|')}`);
    console.log(`RUNBOOK_STEP ${JSON.stringify(await run(pool))}`);
  }
} finally {
  await pool.end();
}
