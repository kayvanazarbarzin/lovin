// Test support for the board extras (T-117, not exported): the tasks API on a migrated Lavin DB
// with the real permission matrix and real SeaweedFS. Team A has two supervisors (`lead`,
// `colleague`), team B one (`outsider`). Board: todo → doing → done (terminal). The clamd
// stand-in speaks the real INSTREAM protocol and reports any body containing EICAR as infected.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { objectStore } from '@lavin/files';
import {
  activateVersion,
  CATALOG,
  insertVersion,
  settingRef,
  syncDefinitions,
} from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startSeaweed,
  withClient,
  type LavinDatabase,
  type TestIssuer,
  type TestPerson,
} from '@lavin/test-kit';
import pg from 'pg';
import { migrate } from '../../../../tools/db-migrate/src/index.ts';
import { buildApp } from '../app.ts';
import { createTokenVerifier } from '../auth.ts';
import { createAuditStore } from '../modules/audit/index.ts';
import { tasksRoutes, type FileServices } from '../modules/tasks/index.ts';

/** clamd stand-in: answers per INSTREAM; `EICAR` anywhere in the body = infected. */
async function startClamdStub(): Promise<Server> {
  const server = createServer((socket) => {
    let received = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      received = Buffer.concat([received, chunk]);
      if (!received.subarray(-4).equals(Buffer.alloc(4))) return;
      const infected = received.includes(Buffer.from('EICAR'));
      socket.end(infected ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

async function seedOrg(pool: pg.Pool, tenant: string) {
  const unit = randomUUID();
  const teams = { a: randomUUID(), b: randomUUID() };
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'kx', 'کانبان')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  for (const [name, id] of Object.entries(teams))
    await pool.query(
      'INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, $4)',
      [tenant, id, unit, `تیم ${name}`],
    );
  return teams;
}

async function seedBoard(pool: pg.Pool, tenant: string) {
  const id = randomUUID();
  await pool.query(
    "INSERT INTO task.board (id, tenant_id, key, name) VALUES ($1, $2, 'ops', 'برد')",
    [id, tenant],
  );
  const column = async (key: string, position: number, terminal: boolean) => {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO task.board_column (board_id, key, name, position, is_terminal)
       VALUES ($1, $2, $2, $3, $4) RETURNING id`,
      [id, key, position, terminal],
    );
    return rows[0]?.id ?? '';
  };
  return {
    id,
    todo: await column('todo', 0, false),
    doing: await column('doing', 1, false),
    done: await column('done', 2, true),
  };
}

async function startDatabase() {
  const database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  const pool = new pg.Pool({ ...database.app, max: 6 });
  await syncDefinitions(pool, CATALOG);
  return { database, pool };
}

async function seedPeople(pool: pg.Pool, tenant: string, teams: { a: string; b: string }) {
  const issuer = await createTestIssuer();
  const person = (team: string) =>
    createPerson(pool, issuer, { tenantId: tenant, role: 'support_supervisor', teams: [team] });
  const people = {
    lead: await person(teams.a),
    colleague: await person(teams.a),
    outsider: await person(teams.b),
  };
  return { issuer, people };
}

async function startFiles() {
  const seaweed = await startSeaweed();
  const store = objectStore({ ...seaweed, bucket: 'lavin-test' });
  await store.ensureBucket();
  const clamd = await startClamdStub();
  const files: FileServices = { store, clamd: null };
  return { seaweed, store, clamd, files };
}

async function startApp(pool: pg.Pool, issuer: TestIssuer, files: FileServices) {
  const audit = createAuditStore(pool);
  const engine = { complete: () => Promise.reject(new Error('standalone cards only')) };
  return buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [tasksRoutes({ pool, audit, engine, files })],
  });
}

export async function startBoardApi() {
  const { database, pool } = await startDatabase();
  const tenant = randomUUID();
  const teams = await seedOrg(pool, tenant);
  const { issuer, people } = await seedPeople(pool, tenant, teams);
  const board = await seedBoard(pool, tenant);
  const { seaweed, store, clamd, files } = await startFiles();
  const app = await startApp(pool, issuer, files);
  const helpers = boardHelpers({ pool, database, tenant, board, actorId: people.lead.id });
  return {
    pool,
    app,
    tenant,
    teams,
    people,
    issuer,
    board,
    store,
    files,
    ...helpers,
    /** Points the API at the clamd stand-in (`up`) or at a closed port. */
    scanner(up: boolean) {
      const port = up ? (clamd.address() as AddressInfo).port : 1;
      files.clamd = { host: '127.0.0.1', port, timeoutMs: 2_000 };
    },
    async stop() {
      await app.close();
      await pool.end();
      clamd.close();
      await seaweed.stop();
      await database.container.stop();
    },
  };
}

function boardHelpers(input: {
  pool: pg.Pool;
  database: LavinDatabase;
  tenant: string;
  board: { id: string; todo: string };
  actorId: string;
}) {
  const { pool, database, tenant, board, actorId } = input;
  return {
    async card(title: string, team: string) {
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO task.task (tenant_id, board_id, column_id, kind, title, team_id)
         VALUES ($1, $2, $3, 'standalone', $4, $5) RETURNING id`,
        [tenant, board.id, board.todo, title, team],
      );
      return rows[0]?.id ?? '';
    },
    /** Activates a tenant setting value directly (the admin flow is tested in admin-settings). */
    async setting(key: string, value: unknown) {
      const definition = CATALOG.find((item) => item.key === key);
      if (!definition) throw new Error(`unknown setting ${key}`);
      const ref = settingRef(definition, tenant, 'prod');
      await withClient(database.app, async (tx) => {
        const version = await insertVersion(tx, ref, { value, actorId, status: 'draft' });
        await activateVersion(tx, ref, version.id, { from: 'draft', replaced: 'superseded' });
      });
    },
  };
}

export type BoardApi = Awaited<ReturnType<typeof startBoardApi>>;

export function caller(api: BoardApi, who: TestPerson) {
  return (method: string, url: string, payload?: unknown) =>
    api.app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: who.headers,
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
}
