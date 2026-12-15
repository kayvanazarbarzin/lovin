// @integration — T-531 end to end on a migrated database with the real permission matrix and a
// local Kavenegar stand-in: an SMS polled from the line opens a conversation, the sender's number
// links the one CRM contact with that phone (national form in the CRM), a second SMS from the same
// number joins the same conversation, and an agent's reply goes out once as an SMS to that number;
// a short code (not a mobile number) cannot be answered.
import { randomBytes, randomUUID } from 'node:crypto';
import { pollKavenegar, sendBot, type BotSend } from '@lavin/channel-gateway';
import { handleOnce, type EventEnvelope, type EventHandler } from '@lavin/events';
import { kekFromBytes, storeSecret } from '@lavin/settings';
import { startKavenegar, type KavenegarStandIn } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { identityResolver, inboxRouter } from './modules/inbox/index.ts';
import { startInboxApi, type InboxApi } from './test-support/inbox.ts';

const apiKey = randomBytes(24).toString('hex');
const kek = kekFromBytes(randomBytes(32));
const account = randomUUID();
const line = '2000660110';
const verified = { supported: true, verified_at: '2026-12-16T00:00:00Z' };
let api: InboxApi;
let tenant: string;
let kavenegar: KavenegarStandIn;

async function addAccount() {
  const name = `chnl.kavenegar.${account}`;
  const credential = JSON.stringify({ api_key: apiKey, line_number: line });
  await storeSecret(api.pool, kek, { tenantId: tenant, name }, credential);
  await api.pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref, mode,
                               status, capabilities)
     SELECT $1, $2, 'kavenegar', $3, 'پیامک', id, 'polling', 'active', $5 FROM conf.secret_ref
      WHERE tenant_id = $2 AND name = $4`,
    [
      account,
      tenant,
      randomBytes(32).toString('base64url'),
      name,
      JSON.stringify({ text: verified, polling: verified }),
    ],
  );
}

beforeAll(async () => {
  api = await startInboxApi();
  const team = await api.pool.query<{ tenant_id: string }>(
    'SELECT tenant_id FROM orgs.team WHERE id = $1',
    [api.teamA],
  );
  tenant = team.rows[0]?.tenant_id ?? '';
  kavenegar = await startKavenegar(apiKey);
  await addAccount();
  await api.pool.query(
    `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, fields, changed_at)
     VALUES ($1, 'contact', '801', 1, $2, now())`,
    [tenant, JSON.stringify({ full_name: 'سارا کریمی', phone: '09121234567' })],
  );
}, 300_000);

afterAll(async () => {
  await kavenegar?.close();
  await api?.close();
});

const deps = () => ({ pool: api.pool, kek, baseUrls: { kavenegar: kavenegar.url } });

/** One SMS in the line's inbox, polled and handled by the inbox consumers; its conversation id. */
async function smsArrives(messageid: number, message: string, sender = '09121234567') {
  const date = Math.floor(Date.now() / 1000);
  kavenegar.inbox.push({
    messageid,
    message,
    sender,
    receptor: line,
    date,
    read: false,
  });
  expect(await pollKavenegar(deps())).toBe(1);
  const { rows } = await api.pool.query<EventEnvelope>(
    `SELECT o.id AS event_id, o.tenant_id, o.event_type, o.schema_version, o.aggregate_type,
            o.aggregate_id, o.aggregate_version::int, o.occurred_at, o.correlation_id,
            o.causation_id, o.actor, o.payload
       FROM evnt.outbox o JOIN chnl.message m ON m.id = o.aggregate_id
      WHERE o.event_type = 'message.received.v1' AND m.account_id = $1
        AND m.external_message_id = $2`,
    [account, String(messageid)],
  );
  const event = rows[0];
  if (!event) throw new Error('no received event');
  const consumers: [string, EventHandler][] = [
    ['inbox-router', inboxRouter()],
    ['identity-resolver', identityResolver()],
  ];
  for (const [consumer, handler] of consumers) {
    await handleOnce({ pool: api.pool, consumer, handler }, event);
  }
  return (event.payload as { conversation_id: string }).conversation_id;
}

describe('SMS channel through the inbox (T-531)', () => {
  it('links the sender number to the contact, keeps one thread and replies by SMS once', async () => {
    const conversation = await smsArrives(501, 'سلام، سفارش من کی می‌رسد؟');
    await api.pool.query('UPDATE chnl.conversation SET team_id = $2 WHERE id = $1', [
      conversation,
      api.teamA,
    ]);
    const { rows } = await api.pool.query(
      `SELECT c.external_chat_id, i.crm_contact_id, i.identity_type, i.identity_value
         FROM chnl.conversation c JOIN cust.identity i ON i.id = c.identity_id WHERE c.id = $1`,
      [conversation],
    );
    expect(rows).toEqual([
      {
        external_chat_id: '+989121234567',
        crm_contact_id: '801',
        identity_type: 'phone',
        identity_value: '+989121234567',
      },
    ]);
    expect(await smsArrives(502, 'لطفاً پیگیری کنید')).toBe(conversation);

    const { supervisorA, supervisorB } = api.people;
    const body = { text: 'سفارش شما فردا می‌رسد.', client_msg_id: randomUUID() };
    const path = `${conversation}/messages`;
    expect((await api.call(supervisorB, 'POST', path, body)).statusCode).toBe(404);
    expect((await api.call(supervisorA, 'POST', path, body)).statusCode).toBe(202);
    const requests = await api.sendRequests(conversation);
    expect(requests).toEqual([
      expect.objectContaining({
        channel: 'kavenegar',
        account_id: account,
        chat_id: '+989121234567',
      }),
    ]);
    const request = requests[0] as BotSend;
    expect(await sendBot(deps(), request)).toBe('sent');
    expect(await sendBot(deps(), request)).toBe('duplicate'); // replayed delivery
    expect(kavenegar.sent.map((sms) => sms.params)).toEqual([
      expect.objectContaining({ receptor: '+989121234567', sender: line, message: body.text }),
    ]);
  });

  it('a short code cannot be answered by SMS: the reply is refused before any send request', async () => {
    const conversation = await smsArrives(503, 'کد تخفیف شما ۱۲۳۴', '10004346');
    await api.pool.query('UPDATE chnl.conversation SET team_id = $2 WHERE id = $1', [
      conversation,
      api.teamA,
    ]);
    const body = { text: 'ممنون', client_msg_id: randomUUID() };
    const refused = await api.call(
      api.people.supervisorA,
      'POST',
      `${conversation}/messages`,
      body,
    );
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({ code: 'UNSUPPORTED_CHANNEL' });
    expect(await api.sendRequests(conversation)).toEqual([]);
  });
});
