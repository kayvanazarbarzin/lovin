// Test support for slice.integration.test.ts (not exported): Flowable with Lavin's listener, the
// slice organization (teams, people, boards) and helpers to pump events and read SSE.
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { handleOnce, type EventEnvelope, type EventHandler } from '@lavin/events';
import { createPerson, freePort, type TestIssuer, type TestPerson } from '@lavin/test-kit';
import { flowableClient, relayEngineEvents } from '@lavin/workflow-facade';
import pg from 'pg';
import { GenericContainer, Wait, type StartedNetwork } from 'testcontainers';

const POSTGRES =
  'pgvector/pgvector:0.8.7-pg16@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f';

async function engineDatabase(network: StartedNetwork, password: string) {
  return new GenericContainer(POSTGRES)
    .withNetwork(network)
    .withNetworkAliases('flowable-db')
    .withEnvironment({ POSTGRES_PASSWORD: password, POSTGRES_DB: 'flowable' })
    .withExposedPorts({ container: 5432, host: await freePort() })
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
    .start();
}

async function engineServer(network: StartedNetwork, secrets: { password: string; rest: string }) {
  const { password, rest } = secrets;
  return new GenericContainer('lavin-flowable:test')
    .withNetwork(network)
    .withEnvironment({
      SPRING_DATASOURCE_URL: 'jdbc:postgresql://flowable-db:5432/flowable',
      SPRING_DATASOURCE_USERNAME: 'postgres',
      SPRING_DATASOURCE_PASSWORD: password,
      SPRING_DATASOURCE_DRIVER_CLASS_NAME: 'org.postgresql.Driver',
      FLOWABLE_REST_APP_ADMIN_USER_ID: 'rest-admin',
      FLOWABLE_REST_APP_ADMIN_PASSWORD: rest,
    })
    .withExposedPorts({ container: 8080, host: await freePort() })
    .withWaitStrategy(
      Wait.forHttp('/flowable-rest/service/management/engine', 8080).withBasicCredentials(
        'rest-admin',
        rest,
      ),
    )
    .withStartupTimeout(300_000)
    .start();
}

export async function startEngine(network: StartedNetwork) {
  const password = randomBytes(16).toString('hex');
  const rest = randomBytes(16).toString('hex');
  const context = resolve(import.meta.dirname, '../../../../infra/compose/flowable');
  const [database] = await Promise.all([
    engineDatabase(network, password),
    GenericContainer.fromDockerfile(context).build('lavin-flowable:test', { deleteOnExit: false }),
  ]);
  const engine = await engineServer(network, { password, rest });
  const data = new pg.Pool({
    host: database.getHost(),
    port: database.getMappedPort(5432),
    user: 'postgres',
    password,
    database: 'flowable',
  });
  const baseUrl = `http://${engine.getHost()}:${engine.getMappedPort(8080)}/flowable-rest`;
  return {
    database,
    engine,
    data,
    flowable: flowableClient({ baseUrl, username: 'rest-admin', password: rest }),
  };
}

type Column = [key: string, name: string, outcome: string | null, terminal: boolean];

async function createBoard(
  pool: pg.Pool,
  tenant: string,
  board: { key: string; name: string; team: string; columns: Column[] },
) {
  const id = randomUUID();
  await pool.query(
    'INSERT INTO task.board (id, tenant_id, key, name, owner_team) VALUES ($1, $2, $3, $4, $5)',
    [id, tenant, board.key, board.name, board.team],
  );
  const columns: Record<string, string> = {};
  for (const [position, [key, name, outcome, terminal]] of board.columns.entries()) {
    const { rows } = await pool.query<{ id: string }>(
      'INSERT INTO task.board_column (board_id, key, name, position, bpm_outcome, is_terminal) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [id, key, name, position, outcome, terminal],
    );
    columns[key] = rows[0]?.id ?? '';
  }
  return { id, columns };
}

async function createTeams(pool: pg.Pool, tenant: string) {
  const [unit, support, brand] = [randomUUID(), randomUUID(), randomUUID()];
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'slice', 'برش عمودی')", [
    tenant,
  ]);
  await pool.query(
    "INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'خدمات')",
    [tenant, unit],
  );
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $4, 'پشتیبانی'), ($1, $3, $4, 'برند')",
    [tenant, support, brand, unit],
  );
  return { unit, support, brand };
}

export async function seedOrganization(pool: pg.Pool, issuer: TestIssuer, tenant: string) {
  const teams = await createTeams(pool, tenant);
  const member = (role: string, team: string): Promise<TestPerson> =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      teams: [team],
      businessUnitId: teams.unit,
    });
  const people = {
    agent: await member('support_agent', teams.support),
    otherAgent: await member('support_agent', teams.support),
    supervisor: await member('support_supervisor', teams.support),
    brand: await member('brand_approver', teams.brand),
  };
  const support = await createBoard(pool, tenant, {
    key: 'support',
    name: 'برد پشتیبانی',
    team: teams.support,
    columns: [
      ['queue', 'صف', null, false],
      ['resolved', 'حل شد', 'resolved', true],
      ['rejected', 'رد شد', 'rejected', true],
    ],
  });
  const content = await createBoard(pool, tenant, {
    key: 'content',
    name: 'برد محتوا',
    team: teams.brand,
    columns: [
      ['awaiting', 'در انتظار تأیید', null, false],
      ['approved', 'تأیید شد', 'approved', false],
      ['changes', 'نیاز به اصلاح', 'changes_requested', false],
      ['published', 'منتشر شد', 'published', true],
    ],
  });
  return { teams, people, support, content };
}

/** Relays engine events, then gives every new outbox event to every consumer twice. */
export function eventPump(
  pools: { lavin: pg.Pool; engine: pg.Pool },
  tenant: string,
  consumers: [string, EventHandler][],
) {
  const delivered = new Set<string>();
  const pump = async () => {
    await relayEngineEvents(pools.engine, pools.lavin, tenant);
    const { rows } = await pools.lavin.query<Record<string, unknown>>(
      'SELECT * FROM evnt.outbox WHERE tenant_id = $1 ORDER BY occurred_at',
      [tenant],
    );
    const fresh = rows.filter((row) => !delivered.has(String(row['id'])));
    for (const row of fresh) {
      delivered.add(String(row['id']));
      const event = {
        ...row,
        event_id: row['id'],
        occurred_at: (row['occurred_at'] as Date).toISOString(),
      } as unknown as EventEnvelope;
      for (const [consumer, handler] of consumers) {
        await handleOnce({ pool: pools.lavin, consumer, handler }, event);
        await handleOnce({ pool: pools.lavin, consumer, handler }, event);
      }
    }
    return fresh.length;
  };
  return async () => {
    for (let round = 0; round < 8 && (await pump()) > 0; round++);
  };
}

export interface StreamedTask {
  id: string;
  title: string;
  version: number;
  column_id: string;
}

/** Reads SSE `data:` lines from the reader until one matches or the time is up. */
export async function nextEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  match: (task: StreamedTask) => boolean,
  timeoutMs = 20_000,
) {
  const decoder = new TextDecoder();
  let text = '';
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    const read = await Promise.race([
      reader.read(),
      new Promise<null>((done) => setTimeout(() => done(null), 500)),
    ]);
    if (read && !read.done) text += decoder.decode(read.value, { stream: true });
    const found = text
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)) as StreamedTask)
      .find(match);
    if (found) return found;
  }
  throw new Error('no matching SSE event');
}
