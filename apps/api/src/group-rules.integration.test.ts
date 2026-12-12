// @integration — T-538 customer groups in business rules, on real Corteza and Flowable 7.2: the
// same 15 % quote discount needs no approval for a deal whose account is in the partners group
// and a manager's approval otherwise; a lead or deal for an account in the Tehran group goes to
// the Tehran team (a lead for any other account stays with its creator, an account the creator
// cannot see is refused); assignment rules and decision tables that name an unknown group are
// refused; a high complaint from a VIP account's contact gets the shorter SLA.
import { randomBytes, randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import {
  complaintSeverity,
  discountApproval,
  quoteApproval,
  supportComplaint,
  toBpmnXml,
  toDmnXml,
} from '@lavin/bpmn';
import { recordAggregateId, syncEntity } from '@lavin/crm-adapter';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { activeVersion, ASSIGNMENT_RULES_KEY, kekFromBytes, PIPELINES_KEY } from '@lavin/settings';
import { createPerson, disableRyukOnWindows, startFlowable } from '@lavin/test-kit';
import { flowableClient } from '@lavin/workflow-facade';
import { Network } from 'testcontainers';
import { afterAll, describe, expect, it } from 'vitest';
import { transaction } from './db.ts';
import { documentConsumer, salesRoutes } from './modules/sales/index.ts';
import { COMPLAINT_PROCESS, startComplaint } from './modules/support/index.ts';
import { workflowRoutes } from './modules/workflows/index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const kek = kekFromBytes(randomBytes(32));
const network = await new Network().start();
// The definition API needs the engine when the app is built, so Flowable starts first.
const bpm = await startFlowable(network);
const engine = flowableClient(bpm.rest);
const api = await startCrmApi(({ pool, audit, crm }) => [
  salesRoutes({ pool, audit, crm, kek }),
  workflowRoutes({ pool, audit, engine }),
]);
const { call, issuer, people, pool, projection, teamA, teamB, tenant } = api;
afterAll(async () => {
  await api.stop();
  await bpm.data.end();
  await bpm.stop();
  await network.stop();
}, 180_000);

const manager = people.managerA;
const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
const author = await createPerson(pool, issuer, { tenantId: tenant, role: 'process_admin' });
const reviewer = await createPerson(pool, issuer, { tenantId: tenant, role: 'process_admin' });

async function account(name: string, who = manager) {
  const made = await call(who, 'POST /accounts', { name, country: 'IR' });
  expect(made.status).toBe(201);
  return String(made.body['id']);
}

/** A manual group holding the accounts (hand includes need no worker run). */
async function group(key: string, accounts: string[]) {
  const made = await call(manager, 'POST /customer-groups', { key, name: key, kind: 'manual' });
  expect(made.status).toBe(201);
  for (const accountId of accounts) {
    const path = `PUT /customer-groups/${String(made.body['id'])}/members/${accountId}`;
    expect((await call(manager, path, { manual: 'include' })).status).toBe(200);
  }
}

/** Proposes a critical tenant setting and has a second admin approve it. */
async function publish(key: string, value: Json) {
  const path = '/admin/settings/' + key;
  const active = await activeVersion(pool, { tenant, key, environment: 'prod' });
  const expected = String(active?.version ?? 0);
  const proposed = await call(operator, `PUT ${path}`, { value }, { 'if-match': expected });
  if (proposed.status !== 202) return proposed;
  const version = Number(proposed.body['version']);
  return call(approver, `POST ${path}/approve`, { version });
}

const partner = await account('شرکای پارس');
const tehran = await account('تهران داده');
const vip = await account('مشتری ویژه');
const plain = await account('حساب عادی');
const unseen = await account('حساب تیم ب', people.managerB);
await group('partners', [partner]);
await group('tehran', [tehran]);
await group('vip', [vip]);

/** Runs the document consumer over the pending document events, as the worker does. */
async function documentRun() {
  const consumer = documentConsumer(tenant, engine, async () => Buffer.from('%PDF-1.4'));
  const { rows } = await pool.query<EventEnvelope>(
    `SELECT *, id AS event_id FROM evnt.outbox o WHERE tenant_id = $1
        AND event_type = 'sale.document.changed.v1' AND NOT EXISTS
        (SELECT 1 FROM evnt.inbox i WHERE i.consumer = $2 AND i.event_id = o.id)
      ORDER BY occurred_at`,
    [tenant, consumer.consumer],
  );
  for (const row of rows) {
    const occurred = new Date(row.occurred_at).toISOString();
    await handleOnce({ pool, ...consumer }, { ...row, occurred_at: occurred });
  }
}

/** A deal of the account, made in the CRM directly and projected; its Lavin id. */
async function dealOf(accountId: string) {
  const access = await loadAccess(pool, {
    kind: 'user',
    groups: [],
    subject: manager.subject,
    tenantId: tenant,
  });
  const fields = { title: 'سرور', account_id: accountId };
  const owner = { teamId: teamA, ownerUserId: manager.id };
  const record = await projection.crm.create(access, 'deal', fields, owner);
  if (!record) throw new Error('deal not created');
  return recordAggregateId(tenant, 'deal', record.id);
}

describe('customer groups in business rules', () => {
  it('the same discount needs approval for one group and not for another', async () => {
    const table = {
      ...discountApproval,
      rules: [
        { id: 'partners', inputs: ['<= 20', '"partners"'], outputs: ['"none"'] },
        { id: 'small', inputs: ['<= 10', '-'], outputs: ['"none"'] },
        { id: 'other', inputs: ['-', '-'], outputs: ['"sales_manager"'] },
      ],
    };
    const deploy = { tenantId: tenant, id: randomUUID() };
    await engine.deployVersion({ ...deploy, kind: 'dmn', xml: await toDmnXml(table) });
    await engine.deployVersion({
      ...deploy,
      id: randomUUID(),
      xml: await toBpmnXml(quoteApproval),
    });
    const deals = [await dealOf(partner), await dealOf(plain)];
    await syncEntity(projection, 'deal', true);
    const ids: string[] = [];
    for (const dealId of deals) {
      const body = { deal_id: dealId, title: 'پیش‌فاکتور', template_key: 'quote' };
      const issued = await call(
        manager,
        'POST /sales/documents',
        { ...body, paragraphs: ['متن'], discount_percent: 15 },
        { 'idempotency-key': randomUUID() },
      );
      expect(issued.status).toBe(201);
      ids.push(String(issued.body['id']));
    }
    await documentRun();
    const { rows } = await pool.query<{ document_id: string; state: string }>(
      'SELECT document_id, state FROM sale.document_version WHERE tenant_id = $1',
      [tenant],
    );
    const state = (id: string) => rows.find((row) => row.document_id === id)?.state;
    expect([state(ids[0] ?? ''), state(ids[1] ?? '')]).toEqual(['ready', 'review']);
  });

  it('refuses assignment rules naming an unknown group', async () => {
    const value = { rules: [{ group: 'nowhere', team_id: teamB }] };
    const refused = await publish(ASSIGNMENT_RULES_KEY, value);
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ code: 'SETTING_TEST_FAILED' });
  });

  it('refuses a decision table naming a missing group, at validation and at deploy', async () => {
    const save = async (key: string) => {
      const rules = [{ id: 'vip', inputs: ['-', `"${key}"`], outputs: ['"PT2H"'] }];
      const xml = await toDmnXml({ ...complaintSeverity(), rules });
      const body = { key: 'DMN-GROUPS', kind: 'dmn', xml };
      const saved = await call(author, 'POST /workflows/definitions', body);
      return `/workflows/definitions/${String(saved.body['id'])}`;
    };
    // The designer reads the group list for its pickers (crm.group.view, owner 2026-12-12).
    expect((await call(author, 'GET /customer-groups')).status).toBe(200);
    const unknown = await call(author, `POST ${await save('nowhere')}/validate`);
    expect([unknown.status, unknown.body['code']]).toEqual([422, 'UNKNOWN_GROUP']);
    await group('vanishing', []);
    const path = await save('vanishing');
    expect((await call(author, `POST ${path}/validate`)).status).toBe(200);
    const variables = { severity: 'low', customerGroups: ['vanishing'] };
    expect((await call(author, `POST ${path}/simulate`, { variables })).body).toEqual({
      path: ['complaint-severity', 'vip'],
    });
    expect((await call(author, `POST ${path}/deploy`)).status).toBe(202);
    // The group is deleted between the request and the second administrator's approval.
    await pool.query("UPDATE sale.customer_group SET deleted_at = now() WHERE key = 'vanishing'");
    const refused = await call(reviewer, `POST ${path}/approve`);
    expect([refused.status, refused.body['code']]).toEqual([422, 'UNKNOWN_GROUP']);
  });

  it('a lead or deal for an account in the Tehran group goes to the Tehran team', async () => {
    const rules = { rules: [{ group: 'tehran', team_id: teamB }] };
    expect((await publish(ASSIGNMENT_RULES_KEY, rules)).status).toBe(200);
    const lead = (accountId: string) =>
      call(manager, 'POST /leads', {
        full_name: 'سرنخ',
        source: 'manual',
        account_id: accountId,
      });
    const placed = await lead(tehran);
    expect(placed.status).toBe(201);
    expect(placed.body).toMatchObject({ account_id: tehran, team_id: teamB, owner_id: null });
    const kept = await lead(plain);
    expect(kept.body).toMatchObject({ team_id: teamA, owner_id: manager.id });
    expect((await lead(unseen)).body).toMatchObject({ code: 'UNKNOWN_ACCOUNT' });
    const stages = [
      { id: 'new', name: 'جدید', probability: 10 },
      { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
    ];
    const pipeline = { key: 'b2b', name: { fa: 'سازمانی' }, stages, transitions: { new: ['won'] } };
    expect((await publish(PIPELINES_KEY, { pipelines: [pipeline] })).status).toBe(200);
    const deal = await call(manager, 'POST /deals', {
      title: 'فروش',
      pipeline_key: 'b2b',
      account_id: tehran,
    });
    expect(deal.status).toBe(201);
    expect(deal.body).toMatchObject({ team_id: teamB });
  });

  it('a high complaint from a VIP account gets the shorter SLA', async () => {
    const base = complaintSeverity();
    const vipHigh = { id: 'vip_high', inputs: ['"high"', '"vip"'], outputs: ['"PT2H"'] };
    const table = { ...base, rules: [vipHigh, ...base.rules] };
    await engine.deploy('complaint-severity', await toDmnXml(table), 'dmn');
    await engine.deploy(
      'complaint',
      await toBpmnXml({ ...supportComplaint, key: COMPLAINT_PROCESS }),
    );
    const durations: unknown[] = [];
    for (const accountId of [vip, plain]) {
      const contact = await call(manager, 'POST /contacts', {
        name: 'مخاطب',
        account_id: accountId,
      });
      expect(contact.status).toBe(201);
      await syncEntity(projection, 'contact', true);
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO care.ticket (tenant_id, title, source, crm_contact_id, severity, team_id)
         VALUES ($1, 'خرابی', 'manual', $2, 'high', $3) RETURNING id`,
        [tenant, contact.body['crm_ref'], teamA],
      );
      const caseId = rows[0]?.id ?? '';
      const event = {
        event_type: 'case.created.v1',
        tenant_id: tenant,
        payload: { case_id: caseId, severity: 'high', team_id: teamA },
      } as unknown as EventEnvelope;
      await transaction(pool, (tx) => startComplaint(engine)(event, tx));
      const started = await pool.query<{ process_instance_id: string }>(
        'SELECT process_instance_id FROM care.ticket WHERE id = $1',
        [caseId],
      );
      const instance = started.rows[0]?.process_instance_id ?? '';
      durations.push((await engine.processVariable(instance, 'slaDuration')).value);
    }
    expect(durations).toEqual(['PT2H', 'PT4H']);
  });
});
