// @integration — T-352 on real Corteza and PostgreSQL: a pipeline saved before T-352 (plain names)
// still loads and stays stored as it was; once names carry English, a user whose language is English
// sees English pipeline and stage names on the deal board and the funnel (Persian where no English
// is set) while a Persian user sees Persian; canned reply titles and in-app notifications follow the
// same language.
import { randomUUID } from 'node:crypto';
import { CANNED_REPLIES_KEY, PIPELINES_KEY } from '@lavin/settings';
import { createPerson, disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, expect, it } from 'vitest';
import { inboxRoutes } from './modules/inbox/index.ts';
import { notifyRoutes } from './modules/notify/index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi(({ pool, audit }) => [
  inboxRoutes({ pool, audit }),
  notifyRoutes({ pool, audit }),
]);
const { call, people, pool, tenant, issuer } = api;
const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
afterAll(async () => {
  await api.stop();
}, 120_000);

const english = people.managerA;
const persian = people.managerB;
await pool.query("UPDATE orgs.user_profile SET ui_locale = 'en' WHERE id = $1", [english.id]);

/** Change a setting; a critical one waits for the second admin, who approves it. */
async function publish(key: string, value: unknown, active: number) {
  const path = '/admin/settings/' + key;
  const proposed = await call(operator, `PUT ${path}`, { value }, { 'if-match': String(active) });
  const version = Number(proposed.body['version']);
  if (proposed.status === 200) return version;
  expect(proposed.status, JSON.stringify(proposed.body)).toBe(202);
  expect((await call(approver, `POST ${path}/approve`, { version })).status).toBe(200);
  return version;
}

const legacy = {
  key: 'b2b',
  name: 'فروش سازمانی',
  stages: [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'qualified', name: 'واجد شرایط', probability: 30 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
    { id: 'lost', name: 'ناموفق', probability: 0, outcome: 'lost' },
  ],
  transitions: { new: ['qualified', 'lost'], qualified: ['won', 'lost'] },
};
const bilingual = {
  ...legacy,
  name: { fa: 'فروش سازمانی', en: 'Enterprise sales' },
  stages: [
    { ...legacy.stages[0], name: { fa: 'جدید', en: 'New' } },
    legacy.stages[1],
    { ...legacy.stages[2], name: { fa: 'موفق', en: 'Won' } },
    { ...legacy.stages[3], name: { fa: 'ناموفق' } },
  ],
};

const board = async (who: typeof english) => {
  const response = await call(who, 'GET /deals/boards/b2b');
  expect(response.status).toBe(200);
  const columns = response.body['columns'] as Json[];
  return { name: response.body['name'], stages: columns.map((column) => column['name']) };
};

const firstVersion = await publish(PIPELINES_KEY, { pipelines: [legacy] }, 0);

it('loads a pipeline saved before T-352 as Persian for every user', async () => {
  const persianNames = ['جدید', 'واجد شرایط', 'موفق', 'ناموفق'];
  expect(await board(english)).toEqual({ name: 'فروش سازمانی', stages: persianNames });
  expect(await board(persian)).toEqual({ name: 'فروش سازمانی', stages: persianNames });
});

it('shows English stage names to an English user, Persian where none is set', async () => {
  await publish(PIPELINES_KEY, { pipelines: [bilingual] }, firstVersion);
  expect(await board(english)).toEqual({
    name: 'Enterprise sales',
    stages: ['New', 'واجد شرایط', 'Won', 'ناموفق'],
  });
  expect(await board(persian)).toEqual({
    name: 'فروش سازمانی',
    stages: ['جدید', 'واجد شرایط', 'موفق', 'ناموفق'],
  });
  const funnel = await call(english, 'GET /reports/sales/funnel?pipeline_key=b2b');
  expect(funnel.status).toBe(200);
  const stages = funnel.body['stages'] as Json[];
  expect(stages.map((stage) => stage['name'])).toEqual(['New', 'واجد شرایط', 'Won', 'ناموفق']);
  // The earlier version is kept exactly as it was saved (nothing rewritten or dropped).
  const { rows } = await pool.query<{ value: unknown }>(
    'SELECT value FROM conf.value WHERE key = $1 AND tenant_id = $2 AND version = $3',
    [PIPELINES_KEY, tenant, firstVersion],
  );
  expect(rows[0]?.value).toEqual({ pipelines: [legacy] });
});

it('gives canned reply titles in the caller language; the text stays as written', async () => {
  const replies = [
    { key: 'hello', title: { fa: 'سلام', en: 'Hello' }, text: 'سلام، چطور کمک کنم؟' },
    { key: 'bye', title: 'خداحافظ', text: 'روز خوش' },
  ];
  await publish(CANNED_REPLIES_KEY, replies, 0);
  const titles = async (who: typeof english) => {
    const response = await call(who, 'GET /inbox/canned-replies');
    expect(response.status).toBe(200);
    return (response.body['items'] as Json[]).map((item) => [item['title'], item['text']]);
  };
  expect(await titles(english)).toEqual([
    ['Hello', 'سلام، چطور کمک کنم؟'],
    ['خداحافظ', 'روز خوش'],
  ]);
  expect(await titles(persian)).toEqual([
    ['سلام', 'سلام، چطور کمک کنم؟'],
    ['خداحافظ', 'روز خوش'],
  ]);
});

it('renders in-app notifications in the reader language', async () => {
  for (const who of [english, persian])
    await pool.query(
      `INSERT INTO chnl.notification
         (tenant_id, request_event_id, user_id, channel, template, params, status)
       VALUES ($1, $2, $3, 'in_app', 'case.escalated', $4, 'delivered')`,
      [tenant, randomUUID(), who.id, JSON.stringify({ case_id: 'C-7' })],
    );
  const subject = async (who: typeof english) =>
    ((await call(who, 'GET /notifications')).body['items'] as Json[])[0]?.['subject'];
  expect(await subject(english)).toBe('Case escalated to a supervisor');
  expect(await subject(persian)).toBe('ارجاع پرونده به سرپرست');
});
