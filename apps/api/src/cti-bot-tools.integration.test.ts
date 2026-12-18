// @integration — T-560 voice bot data tools on a migrated database with the real permission matrix.
// The bot's service principal (role service.voice-bot from the org install) acts on the live call
// it talks on, for the caller matched by number only: case status lists that caller's open cases
// (another customer's never), a case and a callback task are opened as the bot with masked texts,
// and every tool call has an audit row. A case or a callback links the call, so the end-of-call
// follow-up opens no callback task (a status read links nothing). A caller with no contact → 409, audited as denied,
// and nothing written;
// an unknown, ended, answered or other tenant's call → 404; anyone but the bot → 403.
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { transaction } from './db.ts';
import { grantVoiceBot } from './modules/cti/index.ts';
import {
  CALLER,
  CONTACTS,
  endCall,
  startBotToolsWorld,
  STRANGER,
  type BotToolsWorld,
  type Who,
} from './test-support/bot-tools.ts';

disableRyukOnWindows();
let world: BotToolsWorld;

beforeAll(async () => {
  world = await startBotToolsWorld();
}, 300_000);

afterAll(async () => {
  await world?.stop();
});

const TOOLS = {
  status: { url: 'case-status', body: {} },
  case: { url: 'case', body: { subject: 'بستهٔ من دیر رسید؛ شماره‌ام ۰۹۱۲ ۳۴۵ ۶۷۸۹ است' } },
  callback: {
    url: 'callback',
    body: {
      turns: [
        { role: 'caller', text: 'لطفاً با من تماس بگیرید، ۰۹۱۲ ۳۴۵ ۶۷۸۹' },
        { role: 'bot', text: 'درخواست تماس برگشتی ثبت کنم؟' },
      ],
    },
  },
};
const ALL = ['status', 'case', 'callback'] as const;

const use = (
  who: Who,
  tool: keyof typeof TOOLS,
  channel: string,
  body: object = TOOLS[tool].body,
) =>
  world.app.inject({
    method: 'POST',
    url: `/api/v1/cti/calls/bot/${TOOLS[tool].url}`,
    headers: world.headers[who],
    payload: { channel_id: channel, ...body },
  });

const auditRows = async (entityId: string) =>
  (
    await world.pool.query(
      `SELECT actor_type, actor_id, action, entity_type, outcome FROM logs.audit_event
        WHERE entity_id = $1 ORDER BY seq`,
      [entityId],
    )
  ).rows;

const byBot = (action: string, entityType: string) => ({
  actor_type: 'service',
  actor_id: 'lavin-voice-bot',
  action,
  entity_type: entityType,
  outcome: 'success',
});

const callLink = async (callId: string) =>
  (await world.pool.query('SELECT related_type, related_id FROM call.call WHERE id = $1', [callId]))
    .rows[0];
const UNLINKED = { related_type: null, related_id: null };

const counts = async () =>
  (
    await world.pool.query<{ tickets: number; tasks: number }>(
      `SELECT (SELECT count(*)::int FROM care.ticket) AS tickets,
              (SELECT count(*)::int FROM task.task) AS tasks`,
    )
  ).rows[0];

describe('T-560 bot role', () => {
  it('grants the hand-off and the four tool permissions again, with one binding', async () => {
    await transaction(world.pool, (tx) => grantVoiceBot(tx, world.tenants.a));
    const { rows } = await world.pool.query(
      `SELECT r.key, array_agg(p.permission_key ORDER BY p.permission_key) AS permissions,
              (SELECT count(*)::int FROM auth.role_binding b WHERE b.tenant_id = r.tenant_id
                 AND b.principal_type = 'service' AND b.principal_id = 'lavin-voice-bot') AS bindings
         FROM auth.role r JOIN auth.role_permission p ON p.role_id = r.id
        WHERE r.tenant_id = $1 AND r.key = 'service.voice-bot' GROUP BY r.id`,
      [world.tenants.a],
    );
    const permissions = [
      'crm.contact.view',
      'cti.call.transfer',
      'support.case.create',
      'support.case.view',
      'tasks.task.create',
    ];
    expect(rows).toEqual([{ key: 'service.voice-bot', permissions, bindings: 1 }]);
  });
});

describe('T-560 case status', () => {
  it("tells the caller's open cases only, newest first, audited; links nothing", async () => {
    const { cases } = world;
    const call = await world.liveCall('a');
    const response = await use('botA', 'status', call.channel);
    expect(response.statusCode).toBe(200);
    const numbers = await world.pool.query<{ id: string; number: string }>(
      'SELECT id, number FROM care.ticket WHERE id = ANY($1)',
      [[cases.newer, cases.open]],
    );
    const numberOf = (id: string) => Number(numbers.rows.find((row) => row.id === id)?.number);
    expect(response.json()).toEqual({
      cases: [
        { number: numberOf(cases.newer), status: 'new' },
        { number: numberOf(cases.open), status: 'investigating' },
      ],
    });
    expect(await auditRows(call.id)).toEqual([byBot('support.case.view', 'cti.call')]);
    expect(await callLink(call.id)).toEqual(UNLINKED);
  });

  it("never names another tenant's case, even under the same contact id", async () => {
    const call = await world.liveCall('b');
    const response = await use('botB', 'status', call.channel);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ cases: [] });
    expect(await callLink(call.id)).toEqual(UNLINKED);
  });
});

describe('T-560 case and callback', () => {
  it('opens a case for the caller as the bot, with a masked subject, and links the call', async () => {
    const call = await world.liveCall('a');
    const response = await use('botA', 'case', call.channel);
    expect(response.statusCode).toBe(201);
    const { id, number } = response.json();
    const { rows } = await world.pool.query('SELECT * FROM care.ticket WHERE id = $1', [id]);
    expect(rows[0]).toMatchObject({
      tenant_id: world.tenants.a,
      number: String(number),
      title: 'شکایت تلفنی (دستیار صوتی): بستهٔ من دیر رسید؛ شماره‌ام [#] است',
      source: 'phone',
      source_ref: call.id,
      crm_contact_id: CONTACTS.caller,
      status: 'new',
    });
    expect(await auditRows(id)).toEqual([byBot('support.case.create', 'case')]);
    const event = await world.pool.query(
      "SELECT actor FROM evnt.outbox WHERE event_type = 'case.created.v1' AND aggregate_id = $1",
      [id],
    );
    expect(event.rows).toEqual([{ actor: { type: 'service', id: 'lavin-voice-bot' } }]);
    expect(await callLink(call.id)).toEqual({ related_type: 'case', related_id: id });
  });

  it('opens a callback task on the missed-call board with the masked turns', async () => {
    const call = await world.liveCall('a');
    const response = await use('botA', 'callback', call.channel);
    expect(response.statusCode).toBe(201);
    const { id } = response.json();
    const { rows } = await world.pool.query('SELECT * FROM task.task WHERE id = $1', [id]);
    expect(rows[0]).toMatchObject({
      tenant_id: world.tenants.a,
      title: `درخواست تماس برگشتی از دستیار صوتی: با ${CALLER} تماس بگیرید`,
      description: 'مشتری: لطفاً با من تماس بگیرید، [#]\nدستیار: درخواست تماس برگشتی ثبت کنم؟',
      related_type: 'contact',
      related_id: CONTACTS.caller,
    });
    expect(await auditRows(id)).toEqual([byBot('tasks.task.create', 'task')]);
    expect(await callLink(call.id)).toEqual({ related_type: 'task', related_id: id });
  });

  it('a call with a case gets no automatic callback task; one with a status read does', async () => {
    const resolved = await world.liveCall('a');
    expect((await use('botA', 'case', resolved.channel)).statusCode).toBe(201);
    const before = await counts();
    await endCall(world, resolved.id);
    expect(await counts()).toEqual(before);
    const unresolved = await world.liveCall('a');
    expect((await use('botA', 'status', unresolved.channel)).statusCode).toBe(200);
    await endCall(world, unresolved.id);
    expect((await counts())?.tasks).toBe((before?.tasks ?? 0) + 1);
    expect(await callLink(unresolved.id)).toMatchObject({ related_type: 'task' });
  });
});

describe('T-560 refusals', () => {
  it('a caller with no contact → 409 NO_CONTACT from every tool, audited, nothing written', async () => {
    const before = await counts();
    const actions = ['support.case.view', 'support.case.create', 'tasks.task.create'];
    for (const [index, tool] of ALL.entries()) {
      const call = await world.liveCall('a', { from: STRANGER });
      const response = await use('botA', tool, call.channel);
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('NO_CONTACT');
      expect(await callLink(call.id)).toEqual(UNLINKED);
      const refused = { ...byBot(actions[index] as string, 'cti.call'), outcome: 'denied' };
      expect(await auditRows(call.id)).toEqual([refused]);
    }
    expect(await counts()).toEqual(before);
  });

  it('a tenant without the missed-call board → 409 NO_CALLBACK_BOARD', async () => {
    const call = await world.liveCall('b');
    const response = await use('botB', 'callback', call.channel);
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('NO_CALLBACK_BOARD');
    const failed = { ...byBot('tasks.task.create', 'cti.call'), outcome: 'error' };
    expect(await auditRows(call.id)).toEqual([failed]);
  });

  it("an unknown, ended, answered or other tenant's call → 404, audited", async () => {
    const ended = await world.liveCall('a', { ended: true });
    const answered = await world.liveCall('a');
    await world.pool.query(
      "UPDATE call.call SET extension = '101', agent_user_id = $2 WHERE id = $1",
      [answered.id, world.personId],
    );
    const tenantA = await world.liveCall('a');
    for (const tool of ALL) {
      expect((await use('botA', tool, '1766999999.1')).statusCode).toBe(404);
      expect((await use('botA', tool, ended.channel)).statusCode).toBe(404);
      expect((await use('botA', tool, answered.channel)).statusCode).toBe(404);
      expect((await use('botB', tool, tenantA.channel)).statusCode).toBe(404);
    }
    const denials = await world.pool.query<{ action: string }>(
      `SELECT action FROM logs.audit_event WHERE tenant_id = $1 AND outcome = 'denied'
          AND actor_id = 'lavin-voice-bot' ORDER BY seq`,
      [world.tenants.b],
    );
    expect(denials.rows.map((row) => row.action)).toEqual([
      'support.case.view',
      'support.case.create',
      'tasks.task.create',
    ]);
    expect(await callLink(tenantA.id)).toEqual(UNLINKED);
  });

  it('anyone but the bot → 403, also a person holding the permission', async () => {
    const call = await world.liveCall('a');
    for (const tool of ALL) {
      expect((await use('person', tool, call.channel)).statusCode).toBe(403);
      expect((await use('worker', tool, call.channel)).statusCode).toBe(403);
    }
    expect(await callLink(call.id)).toEqual(UNLINKED);
  });

  it('the bot token reads nothing outside its own routes, whatever its role grants', async () => {
    for (const url of ['/api/v1/cases', '/api/v1/me']) {
      const response = await world.app.inject({ url, headers: world.headers.botA });
      expect(response.statusCode).toBe(403);
      const { rows } = await world.pool.query(
        `SELECT actor_id, outcome FROM logs.audit_event WHERE correlation_id = $1`,
        [response.headers['x-correlation-id']],
      );
      expect(rows).toEqual([{ actor_id: 'lavin-voice-bot', outcome: 'denied' }]);
    }
  });

  it('rejects a body that is not exactly the tool input', async () => {
    const call = await world.liveCall('a');
    const contact = { contact_id: CONTACTS.other };
    expect((await use('botA', 'status', call.channel, contact)).statusCode).toBe(400);
    const long = { subject: 'ب'.repeat(201) };
    expect((await use('botA', 'case', call.channel, long)).statusCode).toBe(400);
  });
});
