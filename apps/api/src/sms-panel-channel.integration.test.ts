// @integration — T-531 end to end for an admin-defined SMS panel (Melipayamak template) on a
// migrated database with the real permission matrix and a local panel stand-in: an SMS the panel
// forwards to the account's webhook opens a conversation, the sender's number links the CRM contact
// with that phone, and an agent's reply goes out once through the panel's send request.
import { randomBytes, randomUUID } from 'node:crypto';
import { sendBot, webhookServer, type BotSend } from '@lavin/channel-gateway';
import { handleOnce, type EventEnvelope, type EventHandler } from '@lavin/events';
import { kekFromBytes, SMS_PRESETS, storeSecret } from '@lavin/settings';
import { startSmsPanel, type SmsPanelStandIn } from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { identityResolver, inboxRouter } from './modules/inbox/index.ts';
import { startInboxApi, type InboxApi } from './test-support/inbox.ts';

const kek = kekFromBytes(randomBytes(32));
const account = randomUUID();
const alias = randomBytes(32).toString('base64url');
const secrets = { username: 'lavin-sms', password: randomBytes(16).toString('hex') };
const line = '30001234';
const verified = { supported: true, verified_at: '2026-12-16T00:00:00Z' };
let api: InboxApi;
let tenant: string;
let panel: SmsPanelStandIn;
let gateway: FastifyInstance;

async function addAccount() {
  const template = JSON.stringify(SMS_PRESETS.payamak_panel.template).replace(
    /https:\/\/[a-z0-9.-]+/g,
    panel.url,
  );
  const definition = { ...(JSON.parse(template) as object), secrets, line };
  const name = `chnl.sms_http.${account}`;
  await storeSecret(api.pool, kek, { tenantId: tenant, name }, JSON.stringify(definition));
  await api.pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref, mode,
                               status, capabilities)
     SELECT $1, $2, 'sms_http', $3, 'پنل پیامک', id, 'webhook', 'active', $5 FROM conf.secret_ref
      WHERE tenant_id = $2 AND name = $4`,
    [account, tenant, alias, name, JSON.stringify({ text: verified, webhook: verified })],
  );
}

beforeAll(async () => {
  api = await startInboxApi();
  const team = await api.pool.query<{ tenant_id: string }>(
    'SELECT tenant_id FROM orgs.team WHERE id = $1',
    [api.teamA],
  );
  tenant = team.rows[0]?.tenant_id ?? '';
  panel = await startSmsPanel();
  panel.on('POST /api/SendSMS/SendSMS', { json: { Value: '4511', RetStatus: 1 } });
  await addAccount();
  gateway = webhookServer({ pool: api.pool, kek });
  await api.pool.query(
    `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, fields, changed_at)
     VALUES ($1, 'contact', '802', 1, $2, now())`,
    [tenant, JSON.stringify({ full_name: 'رضا احمدی', phone: '09121234567' })],
  );
}, 300_000);

afterAll(async () => {
  await gateway?.close();
  await panel?.close();
  await api?.close();
});

/** The panel forwards one SMS to the webhook; the inbox consumers handle it; its conversation. */
async function smsArrives(text: string) {
  const query = new URLSearchParams({ from: '09121234567', to: line, body: text });
  const url = `/api/v1/channels/sms_http/webhook/${alias}?${query}`;
  expect((await gateway.inject({ method: 'GET', url })).body).toBe('OK');
  const { rows } = await api.pool.query<EventEnvelope>(
    `SELECT o.id AS event_id, o.tenant_id, o.event_type, o.schema_version, o.aggregate_type,
            o.aggregate_id, o.aggregate_version::int, o.occurred_at, o.correlation_id,
            o.causation_id, o.actor, o.payload
       FROM evnt.outbox o JOIN chnl.message m ON m.id = o.aggregate_id
      WHERE o.event_type = 'message.received.v1' AND m.account_id = $1 AND m.body = $2`,
    [account, text],
  );
  const event = rows[0];
  if (!event) throw new Error('no received event');
  const consumers: [string, EventHandler][] = [
    ['inbox-router', inboxRouter()],
    ['identity-resolver', identityResolver()],
  ];
  for (const [consumer, handler] of consumers)
    await handleOnce({ pool: api.pool, consumer, handler }, event);
  return (event.payload as { conversation_id: string }).conversation_id;
}

describe('SMS panel through the inbox (T-531)', () => {
  it('links the sender to the contact and replies once through the panel', async () => {
    const conversation = await smsArrives('سلام، فاکتور را بفرستید');
    await api.pool.query('UPDATE chnl.conversation SET team_id = $2 WHERE id = $1', [
      conversation,
      api.teamA,
    ]);
    const { rows } = await api.pool.query(
      `SELECT i.crm_contact_id, i.identity_type, i.identity_value
         FROM chnl.conversation c JOIN cust.identity i ON i.id = c.identity_id WHERE c.id = $1`,
      [conversation],
    );
    expect(rows).toEqual([
      { crm_contact_id: '802', identity_type: 'phone', identity_value: '+989121234567' },
    ]);

    const body = { text: 'فاکتور ارسال شد.', client_msg_id: randomUUID() };
    const path = `${conversation}/messages`;
    expect((await api.call(api.people.supervisorA, 'POST', path, body)).statusCode).toBe(202);
    const requests = await api.sendRequests(conversation);
    expect(requests).toEqual([
      expect.objectContaining({
        channel: 'sms_http',
        account_id: account,
        chat_id: '+989121234567',
      }),
    ]);
    const deps = { pool: api.pool, kek, internalHosts: [panel.host] };
    expect(await sendBot(deps, requests[0] as BotSend)).toBe('sent');
    expect(await sendBot(deps, requests[0] as BotSend)).toBe('duplicate'); // replayed delivery
    const sent = panel.requests.filter((seen) => seen.path.endsWith('/SendSMS'));
    expect(sent.map((seen) => Object.fromEntries(new URLSearchParams(seen.body)))).toEqual([
      expect.objectContaining({ to: '09121234567', from: line, text: body.text }),
    ]);
  });
});
