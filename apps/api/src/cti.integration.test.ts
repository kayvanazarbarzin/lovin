// @integration — T-215 screen pop on a migrated database with the real permission matrix: the admin
// maps extensions to users (allow, 403 without permission, 404 for another tenant's connection, 422
// for an unknown user); a call ringing on 101 pops only on the 101 agent's stream, once even when
// the dial event is replayed, with the policy-restricted contact phone hidden for that role; the
// answering extension's agent becomes the call's agent. T-216 click-to-call: one dial request per
// Idempotency-Key, 403 without cti.call.dial, 409 without an extension.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { applyCallEvent, type CallEvent, type Connection } from '@lavin/cti-gateway';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { ctiRoutes } from './modules/cti/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';
import { openStream } from './test-support/stream.ts';

disableRyukOnWindows();

const CALLER = '+989121234567';
let close: () => Promise<void>;
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let address: string;
let connection: Connection;
let otherConnection: string;
let people: Record<'admin' | 'operator101' | 'supervisor102' | 'operator103', TestPerson>;

async function seed(tenant: string, name: string) {
  const id = randomUUID();
  await pool.query('INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, $2)', [tenant, name]);
  await pool.query(
    `INSERT INTO call.pbx_connection (id, tenant_id, name, host, port, tls, inbound_contexts)
     VALUES ($1, $2, 'PBX', 'pbx-a', 5038, false, '{from-trunk}')`,
    [id, tenant],
  );
  return id;
}

async function seedContact(tenant: string) {
  await pool.query(
    `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, fields, changed_at)
     VALUES ($1, 'contact', '9001', 1, $2, now())`,
    [tenant, { title: 'مریم احمدی', phone: CALLER, email: 'maryam@example.com' }],
  );
  await pool.query(
    `INSERT INTO cust.identity (tenant_id, crm_contact_id, identity_type, identity_value, confidence,
       verification, linked_by) VALUES ($1, '9001', 'phone', $2, 0.95, 'agent_confirmed', 'test')`,
    [tenant, CALLER],
  );
  // Only roles with crm.contact.edit see the contact's phone.
  await pool.query(
    `INSERT INTO auth.field_policy (tenant_id, entity, field, required_perm, mode)
     VALUES ($1, 'crm.contact', 'phone', 'crm.contact.edit', 'hide')`,
    [tenant],
  );
}

beforeAll(async () => {
  const started = await startMigratedDatabase(6);
  pool = started.pool;
  const tenant = randomUUID();
  connection = { id: await seed(tenant, 'cti'), tenantId: tenant, inboundContexts: ['from-trunk'] };
  otherConnection = await seed(randomUUID(), 'cti-other');
  await seedContact(tenant);
  const [unit, team] = [randomUUID(), randomUUID()];
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'مرکز تماس')",
    [tenant, team, unit],
  );
  const issuer = await createTestIssuer();
  const person = (role: string) =>
    createPerson(pool, issuer, { tenantId: tenant, role, teams: [team] });
  people = {
    admin: await person('system_admin'),
    operator101: await person('cti_operator'),
    supervisor102: await person('support_supervisor'),
    operator103: await person('cti_operator'),
  };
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
    modules: [ctiRoutes({ pool, audit })],
  });
  address = await app.listen({ port: 0, host: '127.0.0.1' });
  close = async () => {
    await app.close();
    await pool.end();
    await started.database.container.stop();
  };
}, 300_000);

afterAll(async () => {
  await close?.();
});

const putExtensions = (who: TestPerson, id: string, extensions: object[]) =>
  app.inject({
    method: 'PUT',
    url: `/api/v1/cti/connections/${id}/extensions`,
    headers: who.headers,
    payload: { extensions },
  });

const dial = (who: TestPerson, key: string, to: string) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/cti/calls/dial',
    headers: { ...who.headers, 'idempotency-key': key },
    payload: { to, related_type: 'crm.contact', related_id: '9001' },
  });

const stream = (who: TestPerson) => openStream(`${address}/api/v1/cti/stream`, who);

/** Gateway input for one inbound call: the caller's channel, then dials to extensions. */
function inboundCall() {
  const linkedid = `${Date.now() / 1000}`;
  const at = new Date();
  const channel: CallEvent = {
    kind: 'channel',
    channel: {
      uniqueid: linkedid,
      linkedid,
      channel: 'PJSIP/trunk-0001',
      callerNumber: CALLER,
      exten: '2000',
      context: 'from-trunk',
      up: false,
      at,
    },
  };
  const dial = (extension: string, uniqueid: string): CallEvent => ({
    kind: 'dial',
    uniqueid,
    linkedid,
    extension,
    at: new Date(),
  });
  return { linkedid, channel, dial };
}

describe('CTI screen pop (T-215)', () => {
  it('maps extensions: admin only, own tenant only, known users only', async () => {
    const { admin, operator101, supervisor102, operator103 } = people;
    const mapping = [
      { extension: '101', user_id: operator101.id },
      { extension: '102', user_id: supervisor102.id },
      { extension: '103', user_id: operator103.id },
    ];
    expect((await putExtensions(operator101, connection.id, mapping)).statusCode).toBe(403);
    expect((await putExtensions(admin, otherConnection, mapping)).statusCode).toBe(404);
    const stranger = [{ extension: '104', user_id: randomUUID() }];
    const unknown = await putExtensions(admin, connection.id, stranger);
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json()).toMatchObject({ code: 'UNKNOWN_USER' });
    const saved = await putExtensions(admin, connection.id, mapping);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ extensions: mapping });
    const { rows } = await pool.query(
      `SELECT action, outcome FROM logs.audit_event
        WHERE action LIKE 'cti.connection.configure%' ORDER BY seq`,
    );
    expect(rows).toEqual([
      { action: 'cti.connection.configure', outcome: 'denied' },
      { action: 'cti.connection.configure', outcome: 'denied' },
      { action: 'cti.connection.configure.extensions', outcome: 'success' },
    ]);
  });

  it('a call ringing on 101 pops once on the 101 agent only, phone hidden by policy', async () => {
    const seen = {
      operator101: stream(people.operator101),
      supervisor102: stream(people.supervisor102),
      operator103: stream(people.operator103),
    };
    await new Promise((resolve) => setTimeout(resolve, 500));
    const call = inboundCall();
    await applyCallEvent(pool, connection, call.channel);
    const ring101 = call.dial('101', `${call.linkedid}-101`);
    await applyCallEvent(pool, connection, ring101);
    await applyCallEvent(pool, connection, ring101); // replayed AMI event

    const text101 = await seen.operator101.until((data) => data.includes('event: screen_pop'));
    await new Promise((resolve) => setTimeout(resolve, 1_000)); // a duplicate would arrive by now
    const text102 = await seen.supervisor102.until(() => false, 500);
    const text103 = await seen.operator103.until(() => false, 500);
    expect(text101.match(/event: screen_pop/g)).toHaveLength(1);
    const pop = JSON.parse(
      /data: (.*)/.exec(text101.split('event: screen_pop')[1] ?? '')?.[1] ?? '{}',
    );
    expect(pop).toMatchObject({
      call: { direction: 'inbound', caller_number: CALLER, extension: '101' },
      match: { contact_id: '9001', confidence: 0.95 },
      contact: { crm_ref: '9001', name: 'مریم احمدی', email: 'maryam@example.com' },
    });
    expect(pop.contact).not.toHaveProperty('phone');
    expect(text102).not.toContain('screen_pop');
    expect(text103).not.toContain('screen_pop');
  });

  it('a role allowed by the field policy sees the phone; the answering agent owns the call', async () => {
    const seen102 = stream(people.supervisor102);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const call = inboundCall();
    await applyCallEvent(pool, connection, call.channel);
    const leg = `${call.linkedid}-102`;
    await applyCallEvent(pool, connection, call.dial('102', leg));
    const text = await seen102.until((data) => data.includes('event: screen_pop'));
    expect(text).toContain(`"phone":"${CALLER}"`);

    await applyCallEvent(pool, connection, {
      kind: 'dialEnd',
      uniqueid: leg,
      linkedid: call.linkedid,
      disposition: 'answered',
      at: new Date(),
    });
    const { rows } = await pool.query(
      'SELECT extension, agent_user_id FROM call.call WHERE connection_id = $1 AND linkedid = $2',
      [connection.id, call.linkedid],
    );
    expect(rows).toEqual([{ extension: '102', agent_user_id: people.supervisor102.id }]);
  });
});

describe('click-to-call (T-216)', () => {
  it('a retried request with the same key makes one dial request; others are refused', async () => {
    await pool.query("UPDATE call.pbx_connection SET status = 'connected' WHERE id = $1", [
      connection.id,
    ]);
    const key = randomUUID();
    const first = await dial(people.operator101, key, '۰۹۱۲ ۱۲۳ ۴۵۶۷');
    const retried = await dial(people.operator101, key, '09121234567');
    expect(first.statusCode).toBe(202);
    expect(retried.statusCode).toBe(202);
    expect(retried.json()).toEqual(first.json());
    const { rows } = await pool.query(
      'SELECT extension, number, requested_by FROM call.dial_request WHERE tenant_id = $1',
      [connection.tenantId],
    );
    expect(rows).toEqual([
      { extension: '101', number: '09121234567', requested_by: people.operator101.id },
    ]);
    const reused = await dial(people.operator101, key, '09129999999');
    expect(reused.statusCode).toBe(409);
    expect(reused.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });

    expect((await dial(people.admin, randomUUID(), '09121234567')).statusCode).toBe(403);
    await pool.query('DELETE FROM call.agent_extension WHERE user_id = $1', [
      people.operator103.id,
    ]);
    const noExtension = await dial(people.operator103, randomUUID(), '09121234567');
    expect(noExtension.statusCode).toBe(409);
    expect(noExtension.json()).toMatchObject({ code: 'NO_EXTENSION' });
    const audit = await pool.query(
      `SELECT outcome, count(*)::int AS n FROM logs.audit_event
        WHERE action = 'cti.call.dial' GROUP BY outcome ORDER BY outcome`,
    );
    expect(audit.rows).toEqual([
      { outcome: 'denied', n: 1 },
      { outcome: 'success', n: 1 },
    ]);
  });
});
