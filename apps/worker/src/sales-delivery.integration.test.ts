import { randomUUID } from 'node:crypto';
import { documentConsumer } from '@lavin/api';
import { loadAccess } from '@lavin/authz';
import { discountApproval, quoteApproval, toBpmnXml, toDmnXml } from '@lavin/bpmn';
import { recordAggregateId } from '@lavin/crm-adapter';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { disableRyukOnWindows, startFlowable } from '@lavin/test-kit';
import { flowableClient } from '@lavin/workflow-facade';
import pg from 'pg';
import { Network } from 'testcontainers';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { salesDocumentPdf } from './sales-document-pdf.ts';
import { migratedDatabase, startCoreApi } from './test-support/bpm.ts';

disableRyukOnWindows();
let network: Awaited<ReturnType<Network['start']>>;
let bpm: Awaited<ReturnType<typeof startFlowable>>;
let db: Awaited<ReturnType<typeof migratedDatabase>>;
let core: Awaited<ReturnType<typeof startCoreApi>>;
let pool: pg.Pool;
let dealId: string;
let consumer: ReturnType<typeof documentConsumer>;

beforeAll(async () => {
  network = await new Network().start();
  [db, bpm] = await Promise.all([migratedDatabase(), startFlowable(network)]);
  pool = new pg.Pool(db.app);
  core = await startCoreApi(pool);
  const engine = flowableClient(bpm.rest);
  const deploy = { tenantId: core.tenant, id: randomUUID() };
  await engine.deployVersion({ ...deploy, kind: 'dmn', xml: await toDmnXml(discountApproval) });
  await engine.deployVersion({ ...deploy, id: randomUUID(), xml: await toBpmnXml(quoteApproval) });
  consumer = documentConsumer(core.tenant, engine, salesDocumentPdf);
  const access = await loadAccess(pool, {
    kind: 'user',
    groups: [],
    subject: core.manager.subject,
    tenantId: core.tenant,
  });
  const deal = await core.crm.create(
    access,
    'deal',
    { title: 'فروش' },
    { ownerUserId: core.agent.id, teamId: core.team },
  );
  if (!deal) throw new Error('Missing deal');
  dealId = recordAggregateId(core.tenant, 'deal', deal.id);
}, 300000);
afterAll(async () => {
  await core?.stop();
  await pool?.end();
  await bpm?.data.end();
  await Promise.all([bpm?.stop(), db?.container.stop()]);
  await network?.stop();
}, 120000);
const base = '/api/v1/sales/documents';
function post(path: string, body: object, who = core.agent, key = randomUUID()) {
  return fetch(core.baseUrl + base + path, {
    method: 'POST',
    headers: { ...who.headers, 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify(body),
  });
}
async function issued(discount: number, template: string) {
  const body = {
    deal_id: dealId,
    title: 'سند فروش',
    paragraphs: ['پیشنهاد فروش'],
    template_key: template,
    discount_percent: discount,
  };
  const key = randomUUID();
  const response = await post('', body, core.agent, key);
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: string };
  expect(await (await post('', body, core.agent, key)).json()).toMatchObject({ id, version: 1 });
  return id;
}
it('checks permissions and team scope for every staff document operation', async () => {
  const id = await issued(12, 'quote');
  const url = '/' + id;
  const version = { version: 1 };
  const content = { discount_percent: 12, paragraphs: ['پیشنهاد'] };
  for (const [who, status] of [
    [core.outsider, 403],
    [core.otherManager, 404],
  ] as const) {
    expect(
      (await post('', { ...content, deal_id: dealId, template_key: 'quote', title: 'فروش' }, who))
        .status,
    ).toBe(status);
    expect((await fetch(core.baseUrl + base + url, { headers: who.headers })).status).toBe(status);
    expect((await post(url + '/versions', { ...version, ...content }, who)).status).toBe(status);
    expect((await post(url + '/approve', { ...version, approved: true }, who)).status).toBe(status);
    expect((await post(url + '/send', version, who)).status).toBe(status);
  }
  expect((await fetch(core.baseUrl + base + url, { headers: core.agent.headers })).status).toBe(
    200,
  );
});
async function processEvent(id: string, state: string, version = 1) {
  const {
    rows: [event],
  } = await pool.query<EventEnvelope>(
    `SELECT *,id AS event_id FROM evnt.outbox
    WHERE aggregate_id=$1 AND aggregate_version=$2 AND event_type='sale.document.changed.v1' AND payload->>'state'=$3`,
    [id, version, state],
  );
  if (!event) throw new Error('Missing event ' + state);
  await handleOnce({ pool, ...consumer }, event);
}
it('requires BPM approval, serves the PDF, and accepts exactly once across simultaneous requests', async () => {
  const id = await issued(12, 'quote');
  const action = (name: string) => '/' + id + '/' + name;
  const version = { version: 1 };
  expect((await post(action('send'), version)).status).toBe(409);
  await processEvent(id, 'draft');
  expect((await post(action('send'), version)).status).toBe(409);
  expect((await post(action('approve'), { ...version, approved: true })).status).toBe(403);
  expect((await post(action('approve'), { ...version, approved: true }, core.manager)).status).toBe(
    200,
  );
  await processEvent(id, 'approving');
  const sent = await post(action('send'), version);
  expect(sent.status).toBe(200);
  const { url } = (await sent.json()) as { url: string };
  const pdf = await fetch(core.baseUrl + url);
  expect(pdf.status).toBe(200);
  expect(
    Buffer.from(await pdf.arrayBuffer())
      .subarray(0, 5)
      .toString(),
  ).toBe('%PDF-');
  const accept = () => fetch(core.baseUrl + url + '/accept', { method: 'POST' });
  const results = await Promise.all([accept(), accept()]);
  expect(results.map((result) => result.status).sort()).toEqual([204, 410]);
  expect((await fetch(core.baseUrl + url)).status).toBe(410);
  await processEvent(id, 'accepted');
  const {
    rows: [row],
  } = await pool.query<{ process_id: string }>(
    'SELECT process_id FROM sale.document_version WHERE document_id=$1',
    [id],
  );
  expect(await flowableClient(bpm.rest).endEvents(row?.process_id ?? '')).toContain('accepted');
}, 120000);
it('expires the signed contract link and requires a fresh approval for revised content', async () => {
  const id = await issued(2, 'contract');
  await processEvent(id, 'draft');
  const sent = await post('/' + id + '/send', { version: 1, expires_in: 1 });
  expect(sent.status).toBe(200);
  const { url } = (await sent.json()) as { url: string };
  await new Promise((resolve) => setTimeout(resolve, 1100));
  expect((await fetch(core.baseUrl + url + '/accept', { method: 'POST' })).status).toBe(410);
  const revised = await post('/' + id + '/versions', {
    version: 1,
    paragraphs: ['نسخه جدید'],
    discount_percent: 10,
  });
  expect(await revised.json()).toMatchObject({ version: 2, state: 'draft' });
  expect((await post('/' + id + '/send', { version: 1 })).status).toBe(412);
  expect((await post('/' + id + '/send', { version: 2 })).status).toBe(409);
}, 120000);
it('answers 410 on a viewed link once its version is superseded and its run cancelled', async () => {
  const id = await issued(2, 'quote');
  await processEvent(id, 'draft');
  const sent = await post('/' + id + '/send', { version: 1 });
  const { url } = (await sent.json()) as { url: string };
  await processEvent(id, 'sent');
  const open = () => fetch(core.baseUrl + url, { signal: AbortSignal.timeout(20000) });
  expect((await open()).status).toBe(200);
  await processEvent(id, 'viewed');
  const revised = await post('/' + id + '/versions', {
    version: 1,
    paragraphs: ['دوم'],
    discount_percent: 2,
  });
  expect(revised.status).toBe(200);
  await processEvent(id, 'superseded');
  await processEvent(id, 'draft', 2);
  expect((await open()).status).toBe(410);
}, 120000);
