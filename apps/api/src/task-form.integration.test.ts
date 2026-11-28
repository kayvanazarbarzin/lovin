// @integration — T-115 user-task forms on real engines: migrated Lavin DB, Flowable 7.2 + listener,
// the API over HTTP. The content approval task pins the form from `bpm.task_forms`; invalid
// `form_data` → 422 and the Flowable task stays open; valid data completes it with typed variables.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { contentApproval, toBpmnXml } from '@lavin/bpmn';
import { CATALOG, syncDefinitions, TASK_FORMS_KEY, type TaskForms } from '@lavin/settings';
import {
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { Network, type StartedNetwork } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { taskProjector, tasksRoutes } from './modules/tasks/index.ts';
import { eventPump, seedOrganization, startEngine } from './test-support/slice.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
const tenant = randomUUID();
let network: StartedNetwork;
let bpm: Awaited<ReturnType<typeof startEngine>>;
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let base: string;
let org: Awaited<ReturnType<typeof seedOrganization>>;
let settle: () => Promise<void>;

const forms: TaskForms = {
  forms: {
    'BPM-CONTENT-01:approve': {
      type: 'object',
      properties: {
        channel: { type: 'string', title: 'کانال انتشار', enum: ['site', 'bale'] },
        publishOn: { type: 'string', title: 'تاریخ انتشار', format: 'date' },
        budget: { type: 'integer', title: 'بودجه', minimum: 0 },
        rating: { type: 'number', title: 'امتیاز کیفیت', minimum: 0, maximum: 5 },
        urgent: { type: 'boolean', title: 'فوری' },
        note: { type: 'string', title: 'یادداشت', maxLength: 200 },
      },
      required: ['channel', 'publishOn', 'budget'],
    },
  },
};

beforeAll(async () => {
  network = await new Network().start();
  [database, bpm] = await Promise.all([startLavinDatabase(), startEngine(network)]);
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool({ ...database.app, max: 8 });
  org = await seedOrganization(pool, issuer, tenant);
  await syncDefinitions(pool, CATALOG);
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4)`,
    [TASK_FORMS_KEY, tenant, JSON.stringify(forms), randomUUID()],
  );
  await bpm.flowable.deploy('content', await toBpmnXml(contentApproval));
  settle = eventPump({ lavin: pool, bpm }, tenant, [
    ['task-projector', taskProjector({ 'BPM-CONTENT-01': 'content' })],
  ]);
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [tasksRoutes({ pool, audit, engine: bpm.flowable })],
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/v1`;
}, 900_000);

afterAll(async () => {
  await app?.close();
  await Promise.all([pool?.end(), bpm?.data.end()]);
  await Promise.all([bpm?.engine.stop(), database?.container.stop()]);
  await bpm?.database.stop();
  await network?.stop();
}, 120_000);

interface Card {
  id: string;
  version: number;
  form?: { properties: Record<string, unknown> };
}

async function approvalCard(): Promise<Card> {
  const response = await fetch(`${base}/tasks/boards/${org.content.id}`, {
    headers: org.people.brand.headers,
  });
  const board = (await response.json()) as { columns: { tasks: (Card & { title: string })[] }[] };
  const card = board.columns.flatMap((column) => column.tasks).find((task) => !!task.form);
  if (!card) throw new Error('no approval card with a form');
  return card;
}

const drag = (card: Card, formData: Record<string, unknown>) =>
  fetch(`${base}/tasks/${card.id}/transition`, {
    method: 'POST',
    headers: { ...org.people.brand.headers, 'content-type': 'application/json' },
    body: JSON.stringify({
      target_column_id: org.content.columns['approved'],
      expected_version: card.version,
      form_data: formData,
    }),
  });

/** Flowable's stored variables of an instance: name → { type, value }. */
async function engineVariables(processInstanceId: string) {
  const { baseUrl, username, password } = bpm.rest;
  const response = await fetch(
    `${baseUrl}/service/history/historic-variable-instances?processInstanceId=${processInstanceId}`,
    { headers: { authorization: 'Basic ' + btoa(`${username}:${password}`) } },
  );
  const body = (await response.json()) as {
    data: { variable: { name: string; type: string; value: unknown } }[];
  };
  return Object.fromEntries(body.data.map(({ variable }) => [variable.name, variable]));
}

describe('T-115: user-task form gates completion', () => {
  it('invalid form → 422 and the task stays open; valid form completes it typed', async () => {
    const context = { lavinTeamId: org.teams.brand, lavinRelatedType: 'content' };
    const instance = await bpm.flowable.start(contentApproval.key, context, 'post-9');
    await settle();
    const card = await approvalCard();
    expect(Object.keys(card.form?.properties ?? {})).toContain('publishOn');

    const invalid = await drag(card, { channel: 'tv', budget: 1.5, extra: 'x' });
    expect(invalid.status).toBe(422);
    const problem = (await invalid.json()) as { code: string; errors: { path: string }[] };
    expect(problem.code).toBe('FORM_INVALID');
    expect(problem.errors.map((error) => error.path)).toEqual(
      expect.arrayContaining([
        'form_data.channel',
        'form_data.publishOn',
        'form_data.budget',
        'form_data.extra',
      ]),
    );
    const open = await bpm.flowable.tasks(instance.id);
    expect(open.map((task) => task.taskDefinitionKey)).toEqual(['approve']);
    expect((await approvalCard()).version).toBe(card.version);

    const valid = await drag(card, {
      channel: 'bale',
      publishOn: '2026-12-01',
      budget: 1200,
      rating: 4.5,
      urgent: true,
    });
    expect(valid.status).toBe(200);
    expect((await bpm.flowable.tasks(instance.id)).map((task) => task.taskDefinitionKey)).toEqual([
      'publish',
    ]);
    const variables = await engineVariables(instance.id);
    expect(variables['channel']).toMatchObject({ type: 'string', value: 'bale' });
    expect(variables['publishOn']).toMatchObject({ type: 'localDate', value: '2026-12-01' });
    expect(variables['budget']).toMatchObject({ type: 'long', value: 1200 });
    expect(variables['rating']).toMatchObject({ type: 'double', value: 4.5 });
    expect(variables['urgent']).toMatchObject({ type: 'boolean', value: true });
    expect(variables['outcome']).toMatchObject({ value: 'approved' });

    const attempts = await pool.query<{ result: string; reason: string | null }>(
      'SELECT result, reason FROM task.transition WHERE task_id = $1 ORDER BY id',
      [card.id],
    );
    expect(attempts.rows).toEqual([
      { result: 'rejected', reason: 'form_invalid' },
      { result: 'accepted', reason: null },
    ]);
  }, 180_000);
});
