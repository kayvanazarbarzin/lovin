// @integration — SALE-004 across the settings API, Corteza, Postgres and JetStream.
import { randomUUID } from 'node:crypto';
import {
  connectEventBus,
  consume,
  createEvent,
  handleOnce,
  jetStreamPublisher,
  startRelay,
} from '@lavin/events';
import { startProjector } from '@lavin/crm-adapter';
import { LEAD_SCORING_KEY } from '@lavin/settings';
import { createPerson, disableRyukOnWindows, freePort, startOnFreePorts } from '@lavin/test-kit';
import { GenericContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { leadScoringConsumer } from './index.ts';
import { startCrmApi } from './test-support/crm.ts';

disableRyukOnWindows();
const NATS_IMAGE =
  'nats:2.10.29-alpine@sha256:b83efabe3e7def1e0a4a31ec6e078999bb17c80363f881df35edc70fcb6bb927';
const api = await startCrmApi();
const { call, people, pool, tenant, issuer, projection } = api;
const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
const definition = leadScoringConsumer(tenant, projection.crm);
const path = '/admin/settings/' + LEAD_SCORING_KEY;

async function startScoring() {
  const nats = await startOnFreePorts(async () =>
    new GenericContainer(NATS_IMAGE)
      .withCommand(['-js'])
      .withExposedPorts({ container: 4222, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Server is ready/))
      .start(),
  );
  const bus = await connectEventBus({ servers: `${nats.getHost()}:${nats.getMappedPort(4222)}` });
  const consumer = await consume({ ...definition, bus, pool });
  const relay = await startRelay({ pool, publish: jetStreamPublisher(bus.js) });
  const projector = startProjector({ ...projection, entities: ['lead'] });
  return async () => {
    await projector.stop();
    await relay.stop();
    await consumer.stop();
    await bus.connection.drain();
    await nats.stop();
  };
}

let stopScoring: (() => Promise<void>) | undefined;
beforeAll(async () => {
  stopScoring = await startScoring();
});
afterAll(async () => {
  await stopScoring?.();
  await api.stop();
}, 120_000);

const sales = people.managerA;
async function createLead() {
  const lead = await call(sales, 'POST /leads', { full_name: 'سرنخ آزمون', source: 'api' });
  expect(lead.status).toBe(201);
  return `/leads/${String(lead.body['id'])}`;
}

const config = (base: number, expected = base + 10) => ({
  base,
  rules: [
    { field: 'source', equals: 'api', points: 10 },
    { field: 'status', equals: 'qualified', points: 15 },
  ],
  checks: [{ source: 'api', status: 'new', expected }],
});

async function propose(base: number, active: number) {
  const result = await call(
    operator,
    `PUT ${path}`,
    { value: config(base) },
    { 'if-match': String(active) },
  );
  expect(result.status).toBe(202);
  return result.body['version'];
}

async function approve(version: unknown) {
  const approved = await call(approver, `POST ${path}/approve`, { version });
  expect(approved.status).toBe(200);
}

async function waitForScore(lead: string, score: number, override: number | null = null) {
  await expect
    .poll(async () => (await call(sales, `GET ${lead}`)).body, { timeout: 55_000 })
    .toMatchObject({ score, score_override: override });
}

it('SALE-004 validates rule data and runs examples before allowing approval', async () => {
  const invalid = await call(
    operator,
    `PUT ${path}`,
    { value: { base: 101 } },
    { 'if-match': '0' },
  );
  expect(invalid.body['code']).toBe('VALIDATION_FAILED');
  const fails = await call(operator, `PUT ${path}`, { value: config(10, 19) }, { 'if-match': '0' });
  expect(fails.body['code']).toBe('SETTING_TEST_FAILED');
  const denied = await call(sales, `PUT ${path}`, { value: config(10) }, { 'if-match': '0' });
  expect(denied.status).toBe(403);
});

it('SALE-004 activates and rolls back scoring within the acceptance window, preserving overrides', async () => {
  const lead = await createLead();
  await expect
    .poll(
      async () =>
        (
          await pool.query(
            "SELECT 1 FROM sale.crm_record WHERE tenant_id = $1 AND entity = 'lead'",
            [tenant],
          )
        ).rowCount,
    )
    .toBe(1);
  const first = await propose(10, 0);
  expect((await call(operator, `POST ${path}/approve`, { version: first })).status).toBe(403);
  await approve(first);
  await waitForScore(lead, 20);
  const live = await call(sales, `GET ${lead}`);
  const override = { score_override: 91, score_override_reason: 'sales_review' };
  const headers = { 'if-match': live.etag };
  expect((await call(sales, `PATCH ${lead}`, { score_override: 91 }, headers)).status).toBe(400);
  expect((await call(people.outsider, `PATCH ${lead}`, override, headers)).status).toBe(403);
  expect((await call(people.managerB, `PATCH ${lead}`, override, headers)).status).toBe(404);
  expect((await call(sales, `PATCH ${lead}`, override, headers)).status).toBe(200);

  await approve(await propose(40, Number(first)));
  await waitForScore(lead, 50, 91);
  const reverted = await call(operator, `POST ${path}/rollback`, { to_version: first });
  expect(reverted.status).toBe(202);
  await approve(reverted.body['version']);
  await waitForScore(lead, 20, 91);
  await assertOverrideAudit(lead);
});

async function assertOverrideAudit(lead: string) {
  const { rows } = await pool.query<{ changes: unknown }>(
    `SELECT changes FROM logs.audit_event
      WHERE tenant_id = $1 AND entity_id = $2 AND actor_id = $3
        AND action = 'crm.lead.edit' AND outcome = 'success'`,
    [tenant, lead.split('/').at(-1), sales.id],
  );
  expect(rows).toMatchObject([
    { changes: { score_override: 91, score_override_reason: 'sales_review' } },
  ]);
}

it('requires a reason to clear the manual override', async () => {
  const lead = await createLead();
  await waitForScore(lead, 20);
  const { etag } = await call(sales, `GET ${lead}`);
  const set = await call(
    sales,
    `PATCH ${lead}`,
    {
      score_override: 0,
      score_override_reason: 'verified_information',
    },
    { 'if-match': etag },
  );
  expect(set.body['score_override']).toBe(0);
  const headers = { 'if-match': set.etag };
  expect((await call(sales, `PATCH ${lead}`, { score_override: null }, headers)).status).toBe(400);
  const cleared = await call(
    sales,
    `PATCH ${lead}`,
    {
      score_override: null,
      score_override_reason: 'review_complete',
    },
    headers,
  );
  expect(cleared.body).toMatchObject({ score: 20, score_override: null });
});

it('SALE-004 recomputes when a lead is created or edited under the active rules', async () => {
  const lead = await createLead();
  await waitForScore(lead, 20);
  const live = await call(sales, `GET ${lead}`);
  const edited = await call(
    sales,
    `PATCH ${lead}`,
    { status: 'qualified' },
    { 'if-match': live.etag },
  );
  expect(edited.status).toBe(200);
  await waitForScore(lead, 35);
});

it('retries a delivery interrupted before ack and deduplicates the next delivery', async () => {
  await stopScoring?.();
  stopScoring = undefined;
  const lead = await createLead();
  const before = await call(sales, `GET ${lead}`);
  expect(before.body['score']).toBe(0);
  const event = createEvent({
    event_type: 'crm.lead.changed.v1',
    schema_version: 1,
    tenant_id: tenant,
    aggregate_type: 'crm_lead',
    aggregate_id: String(before.body['id']),
    aggregate_version: 1,
    correlation_id: randomUUID(),
    actor: { type: 'service', id: 'crm-projector' },
    payload: {},
  });
  const handler: typeof definition.handler = async (delivery, tx) => {
    await definition.handler(delivery, tx);
    throw new Error('interrupted before ack');
  };
  await expect(handleOnce({ ...definition, handler, pool }, event)).rejects.toThrow('interrupted');
  const changed = await call(sales, `GET ${lead}`);
  expect(changed.body['score']).toBe(20);
  expect(changed.etag).not.toBe(before.etag);
  expect(await handleOnce({ ...definition, pool }, event)).toBe(true);
  expect(await handleOnce({ ...definition, pool }, event)).toBe(false);
  expect((await call(sales, `GET ${lead}`)).etag).toBe(changed.etag);
});
