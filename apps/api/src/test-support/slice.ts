// Test support for slice.integration.test.ts (not exported): Flowable with Lavin's listener, the
// slice organization (teams, people, boards) and helpers to pump events and read SSE.
import { randomUUID } from 'node:crypto';
import { handleOnce, type EventEnvelope, type EventHandler } from '@lavin/events';
import { createPerson, startFlowable, type TestIssuer, type TestPerson } from '@lavin/test-kit';
import { externalWorkerClient, flowableClient, relayEngineEvents } from '@lavin/workflow-facade';
import pg from 'pg';
import type { StartedNetwork } from 'testcontainers';
import { slaDueHandler } from '../modules/support/index.ts';

export async function startEngine(network: StartedNetwork) {
  const started = await startFlowable(network);
  return {
    ...started,
    flowable: flowableClient(started.rest),
    jobs: externalWorkerClient(started.rest),
  };
}

type Engine = Awaited<ReturnType<typeof startEngine>>;

/**
 * Runs the `sla.due` service-task jobs as apps/worker does (T-121) and waits for each instance's
 * SLA timer: Flowable continues a completed external job asynchronously. Returns how many ran.
 */
async function runSlaJobs(bpm: Engine, lavin: pg.Pool, tenant: string) {
  const handler = slaDueHandler({ db: lavin, tenantId: tenant });
  const acquired = await bpm.jobs.acquire({ topic: 'sla.due', workerId: 'test', count: 10 });
  for (const job of acquired) {
    await bpm.jobs.complete(job.id, 'test', await handler(job));
    for (let tries = 0; tries < 75; tries++) {
      if ((await bpm.flowable.timers(job.processInstanceId)).length) break;
      await new Promise((done) => setTimeout(done, 200));
    }
  }
  return acquired.length;
}

export type Column = [key: string, name: string, outcome: string | null, terminal: boolean];

export async function createBoard(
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
  // Round-the-clock calendar (T-121), so the short test SLAs fire whatever the day and hour.
  await pool.query(
    `INSERT INTO orgs.work_calendar (tenant_id, name, work_week, day_start, day_end, official_holidays)
     VALUES ($1, '24/7', '{0,1,2,3,4,5,6}', '00:00', '24:00', false)`,
    [tenant],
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
      ['awaiting', 'در انتظار', null, false],
      ['reviewed', 'بازبینی شد', 'reviewed', false],
      ['approved', 'تأیید شد', 'approved', false],
      ['changes', 'نیاز به اصلاح', 'changes_requested', false],
      ['published', 'منتشر شد', 'published', true],
    ],
  });
  return { teams, people, support, content };
}

/**
 * Runs `sla.due` jobs, relays engine events, then gives every new outbox event to every consumer
 * twice.
 */
export function eventPump(
  pools: { lavin: pg.Pool; bpm: Engine },
  tenant: string,
  consumers: [string, EventHandler][],
) {
  const delivered = new Set<string>();
  const pump = async () => {
    const ran = await runSlaJobs(pools.bpm, pools.lavin, tenant);
    await relayEngineEvents(pools.bpm.data, pools.lavin, tenant);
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
    return fresh.length + ran;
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
