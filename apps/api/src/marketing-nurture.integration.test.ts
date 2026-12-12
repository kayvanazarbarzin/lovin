// @integration — T-514 nurture programs (MKT-011) on a migrated DB with the real matrix, behind
// `feature.marketing.nurture`. Program: wait 24 h → send → branch on a link click (48 h) → exit,
// else → reminder. A contact walks wait → send → branch → exit with one send per step, also when
// the worker dies inside the send and when it dies holding a lease; an unsubscribe stops further
// sends; a contact without consent is skipped and logged; a won deal enrols its contact.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { createEvent } from '@lavin/events';
import { recordAggregateId } from '@lavin/crm-adapter';
import { isFeatureEnabled } from '@lavin/settings';
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { transaction } from './db.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { marketingRoutes, nurtureEnrollConsumer, runNurture } from './modules/marketing/index.ts';
import { claimDue } from './modules/marketing/nurture-runner.ts';
import { startMigratedDatabase } from './test-support/database.ts';
import { consent, ids, people, seedNurture, tenant } from './test-support/nurture.ts';

disableRyukOnWindows();
const WEB = 'https://crm.example.ir';
const HOUR = 3_600_000;
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
type Json = Record<string, unknown>;
let t0: Date;
let manager: TestPerson;
const at = (hours: number) => new Date(t0.getTime() + hours * HOUR);

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  pool = started.pool;
  const issuer = await createTestIssuer();
  await seedNurture(pool, issuer);
  manager = people.manager;
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
       activated_at) VALUES ('feature.marketing.nurture', $1, 'prod', 'true', 1, 'active', $2, now())`,
    [tenant, manager.id],
  );
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [marketingRoutes({ pool, audit, webUrl: WEB })],
  });
  close = async () => {
    await app.close();
    await pool.end();
    await started.database.container.stop();
  };
}, 300_000);

afterAll(async () => {
  await close?.();
});

async function send(line: string, body?: Json, who: TestPerson | null = manager) {
  const [method, url] = line.split(' ') as ['GET' | 'POST', string];
  const reply = await app.inject({
    method,
    url: '/api/v1' + url,
    headers: who?.headers ?? {},
    ...(body ? { payload: body } : {}),
  });
  return { status: reply.statusCode, body: reply.json() as Json };
}

const STEPS = () => [
  { type: 'wait', hours: 24 },
  {
    type: 'send',
    channel: 'email',
    account_id: ids.account,
    subject: 'پیشنهاد زمستانه',
    text: 'سلام، پیشنهاد ما را ببینید: {{link}}',
    link_code: ids.code,
  },
  { type: 'branch', event: 'link_clicked', within_hours: 48, then: 3, else: 4 },
  { type: 'exit' },
  { type: 'send', channel: 'email', account_id: ids.account, text: 'یادآوری پیشنهاد' },
];

const enrollment = async (contact: string) =>
  (
    await pool.query<Json>(
      `SELECT id, status, exit_reason, step_index FROM mktg.nurture_enrollment
        WHERE crm_contact_id = $1 AND tenant_id = $2 ORDER BY entered_at LIMIT 1`,
      [contact, tenant],
    )
  ).rows[0] as Json;
const sends = async (enrollmentId: unknown) =>
  (
    await pool.query<{ payload: Json }>(
      `SELECT payload FROM evnt.outbox WHERE event_type = 'message.send.requested.v1'
        AND aggregate_id = $1`,
      [enrollmentId],
    )
  ).rows;
const logOf = async (enrollmentId: unknown) =>
  (
    await pool.query<Json>(
      `SELECT step_index, outcome, reason FROM mktg.nurture_step_log
        WHERE enrollment_id = $1 ORDER BY step_index`,
      [enrollmentId],
    )
  ).rows;
const run = (hours: number, more: Record<string, unknown> = {}) =>
  runNurture(pool, { webUrl: WEB, now: at(hours), ...more });

/** A program with the steps, activated, with the contacts enrolled; returns its id. */
async function program(name: string, contacts: string[]) {
  const created = await send('POST /marketing/nurture-programs', {
    business_unit_id: ids.unit,
    name,
    steps: STEPS(),
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = String(created.body['id']);
  const early = await send(`POST /marketing/nurture-programs/${id}/enrollments`, {
    contact_ids: contacts,
  });
  expect([early.status, early.body['code']]).toEqual([409, 'PROGRAM_NOT_ACTIVE']);
  await send(`POST /marketing/nurture-programs/${id}/activate`);
  const enrolled = await send(`POST /marketing/nurture-programs/${id}/enrollments`, {
    contact_ids: [...contacts, ...contacts],
  });
  expect(enrolled.body).toEqual({ enrolled: contacts.length });
  ids.program = id;
  return id;
}

describe('T-514 nurture programs', () => {
  it('walks wait → send → branch → exit with one send, through a crash and a lost lease', async () => {
    await program('پرورش زمستان', ['801']);
    t0 = new Date(Date.now() + 1000);
    const c1 = await enrollment('801');
    await run(0);
    expect(await logOf(c1['id'])).toEqual([]);
    expect(await run(25)).toBe(1);
    const killed = () => {
      throw new Error('worker killed');
    };
    await expect(run(25.1, { afterSend: killed })).rejects.toThrow('worker killed');
    expect(await sends(c1['id'])).toHaveLength(0);
    expect(await run(25.1)).toBe(0);
    const owner = randomUUID();
    const claimed = await claimDue(pool, { now: at(25.2), owner, leaseMs: 60_000, limit: 10 });
    expect(claimed).toEqual([c1['id']]);
    expect(await run(25.2)).toBe(0);
    expect(await run(25.3)).toBe(1);
    const sent = await sends(c1['id']);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.payload).toMatchObject({
      channel: 'email',
      to: 'a@example.ir',
      purpose: 'marketing',
    });
    expect(String(sent[0]?.payload['text'])).toContain(`${WEB}/l/${ids.code}?nurture=${c1['id']}`);
    const click = await app.inject({
      method: 'GET',
      url: `/api/v1/public/marketing/links/${ids.code}?nurture=${c1['id']}`,
    });
    expect(click.statusCode).toBe(302);
    await run(25.4);
    await run(25.5);
    expect(await enrollment('801')).toMatchObject({ status: 'exited', exit_reason: 'completed' });
    expect(await logOf(c1['id'])).toEqual([
      { step_index: 0, outcome: 'waited', reason: null },
      { step_index: 1, outcome: 'sent', reason: null },
      { step_index: 2, outcome: 'branched', reason: 'then' },
      { step_index: 3, outcome: 'exited', reason: null },
    ]);
    expect(await sends(c1['id'])).toHaveLength(1);
  });

  it('stops an unsubscribed contact and skips one without consent, logged', async () => {
    await program('پرورش دوم', ['802', '803']);
    const c2 = await enrollment('802');
    const c3 = await enrollment('803');
    await run(26);
    await run(26.1);
    expect(await sends(c2['id'])).toHaveLength(1);
    await consent('802', false);
    for (const hours of [26.2, 74.2, 74.3]) await run(hours);
    expect(await enrollment('802')).toMatchObject({
      status: 'exited',
      exit_reason: 'unsubscribed',
    });
    expect(await sends(c2['id'])).toHaveLength(1);
    expect(await logOf(c2['id'])).toEqual([
      { step_index: 0, outcome: 'waited', reason: null },
      { step_index: 1, outcome: 'sent', reason: null },
      { step_index: 2, outcome: 'branched', reason: 'else' },
      { step_index: 4, outcome: 'skipped', reason: 'opted_out' },
    ]);
    expect(await enrollment('803')).toMatchObject({ status: 'exited', exit_reason: 'completed' });
    expect(await sends(c3['id'])).toHaveLength(0);
    expect(await logOf(c3['id'])).toEqual([
      { step_index: 0, outcome: 'waited', reason: null },
      { step_index: 1, outcome: 'skipped', reason: 'no_consent' },
      { step_index: 2, outcome: 'branched', reason: 'else' },
      { step_index: 4, outcome: 'skipped', reason: 'no_consent' },
    ]);
    const events = await pool.query<{ event_type: string }>(
      `SELECT event_type FROM evnt.outbox WHERE event_type LIKE 'marketing.nurture.%'
         AND aggregate_id = ANY ($1::uuid[])`,
      [[c2['id'], c3['id']]],
    );
    expect(new Set(events.rows.map((row) => row.event_type))).toEqual(
      new Set([
        'marketing.nurture.enrolled.v1',
        'marketing.nurture.step_sent.v1',
        'marketing.nurture.exited.v1',
      ]),
    );
  });

  it('enrols the contact of a won deal when the program is triggered by it', async () => {
    const created = await send('POST /marketing/nurture-programs', {
      business_unit_id: ids.unit,
      name: 'پس از خرید',
      trigger_event: 'deal.won.v1',
      steps: [{ type: 'exit' }],
    });
    const program = String(created.body['id']);
    await send(`POST /marketing/nurture-programs/${program}/activate`);
    await pool.query(
      `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, fields, changed_at)
       VALUES ($1, 'deal', '901', 1, $2, now())`,
      [tenant, { contact_id: recordAggregateId(tenant, 'contact', '804'), stage: 'won' }],
    );
    const event = createEvent({
      tenant_id: tenant,
      event_type: 'deal.won.v1',
      schema_version: 1,
      aggregate_type: 'deal',
      aggregate_id: recordAggregateId(tenant, 'deal', '901'),
      aggregate_version: 1,
      correlation_id: randomUUID(),
      actor: { type: 'user', id: manager.id },
      payload: { deal_id: recordAggregateId(tenant, 'deal', '901') },
    });
    await transaction(pool, (tx) => nurtureEnrollConsumer()(event, tx));
    const view = await send(`GET /marketing/nurture-programs/${program}`);
    expect(view.body['enrollments']).toEqual({ active: 1, exited: 0 });
  });
});
