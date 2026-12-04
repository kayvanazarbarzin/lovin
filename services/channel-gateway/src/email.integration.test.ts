// @integration — T-112 on a migrated database and GreenMail (SMTP + IMAP): outbound mail only from
// `message.send.requested.v1`, exactly once per client_msg_id; inbound IMAP into chnl.message with
// dedupe; after the signed unsubscribe link no marketing mail reaches that address.
import { randomBytes, randomUUID } from 'node:crypto';
import { createEvent, handleOnce, type EventHandler } from '@lavin/events';
import { kekFromBytes } from '@lavin/settings';
import {
  disableRyukOnWindows,
  GREENMAIL_PASSWORD,
  MIGRATIONS_DIR,
  startGreenMail,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
  type StartedGreenMail,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import nodemailer from 'nodemailer';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import {
  checkChannelHealth,
  emailSendHandler,
  pollMailbox,
  SEND_REQUESTED_EVENT,
  smtpSender,
  webhookServer,
  type MailSender,
} from './index.ts';
import { createEmailAccount, readInbox, receiptsOf } from './test-support/email.ts';

disableRyukOnWindows();
const SALES = 'sales@lavin.test';
const CUSTOMER = 'customer@example.test';
const OTHER = 'other@example.test';
const PUBLIC_URL = 'https://channels.lavin.test';
const tenant = randomUUID();
const account = randomUUID();
const alias = randomBytes(32).toString('base64url');
const kek = kekFromBytes(randomBytes(32));
let database: LavinDatabase;
let pool: pg.Pool;
let mail: StartedGreenMail;
let app: FastifyInstance;

beforeAll(async () => {
  [database, mail] = await Promise.all([
    startLavinDatabase(),
    startGreenMail([SALES, CUSTOMER, OTHER]),
  ]);
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 8 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'mail', 'Mail')", [
    tenant,
  ]);
  await createEmailAccount(
    { pool, kek, mail },
    { tenantId: tenant, accountId: account, alias, from: SALES },
  );
  app = webhookServer({ pool, kek });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), mail?.stop()]);
});

function request(payload: Record<string, unknown>) {
  return createEvent({
    tenant_id: tenant,
    event_type: SEND_REQUESTED_EVENT,
    schema_version: 1,
    aggregate_type: 'message',
    aggregate_id: String(payload['client_msg_id']),
    aggregate_version: 1,
    correlation_id: randomUUID(),
    actor: { type: 'service', id: 'test' },
    payload: { channel: 'email', account_id: account, purpose: 'service', ...payload },
  });
}

const run = (handler: EventHandler, event: ReturnType<typeof request>) =>
  handleOnce({ pool, consumer: 'email-sender', handler }, event);

const inbox = (address: string) => readInbox(mail, address);
const receipts = (clientMsgId: string) => receiptsOf(pool, clientMsgId);

describe('email channel (T-112)', () => {
  it('sends from the outbox event exactly once, even for duplicate events', async () => {
    const handler = emailSendHandler({ pool, kek, publicUrl: PUBLIC_URL });
    const clientMsgId = randomUUID();
    const first = request({
      client_msg_id: clientMsgId,
      to: CUSTOMER,
      subject: 'پاسخ درخواست ۱۲',
      text: 'سلام، درخواست شما ثبت شد.',
    });
    expect(await run(handler, first)).toBe(true);
    expect(await run(handler, first)).toBe(false); // same event: inbox dedupe
    expect(
      await run(
        handler,
        request({ client_msg_id: clientMsgId, to: CUSTOMER, subject: 'x', text: 'x' }),
      ),
    ).toBe(true);
    const received = await inbox(CUSTOMER);
    expect(received.map((message) => message.subject)).toEqual(['پاسخ درخواست ۱۲']);
    expect(received[0]?.text).toContain('درخواست شما ثبت شد');
    expect(received[0]?.headers.has('list')).toBe(false); // service mail: no List-Unsubscribe
    expect(await receipts(clientMsgId)).toEqual(['queued', 'sent']);
  });

  it('a failed SMTP attempt is retried by the consumer and then sent once', async () => {
    let calls = 0;
    const flaky: MailSender = async (target, message) => {
      calls += 1;
      if (calls === 1) throw new Error('421 service not available');
      return smtpSender(target, message);
    };
    const handler = emailSendHandler({ pool, kek, publicUrl: PUBLIC_URL, sender: flaky });
    const clientMsgId = randomUUID();
    const event = request({
      client_msg_id: clientMsgId,
      to: OTHER,
      subject: 'تلاش دوباره',
      text: 'متن',
    });
    await expect(run(handler, event)).rejects.toThrow('421');
    expect(await run(handler, event)).toBe(true);
    expect(await run(handler, event)).toBe(false);
    expect(calls).toBe(2);
    expect(await receipts(clientMsgId)).toEqual(['queued', 'failed', 'sent']);
    expect((await inbox(OTHER)).map((message) => message.subject)).toEqual(['تلاش دوباره']);
  });

  it('receives over IMAP into the inbox model once, with subject, body and attachments', async () => {
    const customerSmtp = nodemailer.createTransport({
      host: mail.host,
      port: mail.smtpPort,
      secure: false,
      auth: { user: CUSTOMER, pass: GREENMAIL_PASSWORD },
    });
    const messageId = `<${randomUUID()}@example.test>`;
    const raw = {
      from: CUSTOMER,
      to: SALES,
      subject: 'استعلام قیمت',
      text: 'قیمت پکیج طلایی چند است؟',
      messageId,
      attachments: [{ filename: 'فهرست.txt', content: 'اقلام' }],
    };
    await customerSmtp.sendMail(raw);
    expect(await pollMailbox(pool, kek, account)).toEqual({ stored: 1, duplicates: 0, skipped: 0 });
    expect(await pollMailbox(pool, kek, account)).toEqual({ stored: 0, duplicates: 0, skipped: 0 });
    await customerSmtp.sendMail(raw); // same Message-ID again (resent copy)
    expect(await pollMailbox(pool, kek, account)).toEqual({ stored: 0, duplicates: 1, skipped: 0 });
    customerSmtp.close();
    const { rows } = await pool.query(
      `SELECT c.external_chat_id, m.subject, m.body, m.attachments, m.author_id FROM chnl.message m
         JOIN chnl.conversation c ON c.id = m.conversation_id
        WHERE m.direction = 'in' AND m.external_message_id = $1`,
      [messageId],
    );
    expect(rows).toEqual([
      expect.objectContaining({
        external_chat_id: CUSTOMER,
        author_id: CUSTOMER,
        subject: 'استعلام قیمت',
      }),
    ]);
    expect(rows[0].body).toContain('پکیج طلایی');
    expect(rows[0].attachments).toEqual([
      expect.objectContaining({ filename: 'فهرست.txt', content_type: 'text/plain' }),
    ]);
    const events = await pool.query(
      "SELECT payload FROM evnt.outbox WHERE event_type = 'message.received.v1'",
    );
    expect(events.rows).toEqual([
      { payload: expect.objectContaining({ account_id: account, provider: 'email' }) },
    ]);
  });
});

describe('email health through the connector (T-201)', () => {
  it('a reachable SMTP login is up', async () => {
    expect(await checkChannelHealth({ pool, kek })).toBe(1);
    const { rows } = await pool.query<{ health: string }>(
      'SELECT health FROM chnl.account WHERE id = $1',
      [account],
    );
    expect(rows[0]?.health).toBe('up');
  });
});

describe('unsubscribe (SALE-012)', () => {
  const handler = () => emailSendHandler({ pool, kek, publicUrl: PUBLIC_URL });
  const marketing = (to: string, subject: string) =>
    request({
      client_msg_id: randomUUID(),
      to,
      subject,
      text: 'تخفیف ویژه پاییز',
      purpose: 'marketing',
    });
  const optIn = (address: string) =>
    pool.query(
      `INSERT INTO cust.consent (tenant_id, purpose, channel, granted, address, evidence)
       VALUES ($1, 'marketing', 'email', true, $2, '{"source":"form"}')`,
      [tenant, address],
    );
  const subjects = async (address: string) =>
    (await inbox(address)).map((message) => message.subject);

  it('marketing mail without an opt-in is suppressed', async () => {
    const before = await subjects(OTHER);
    const noConsent = marketing(OTHER, 'بدون رضایت');
    await run(handler(), noConsent);
    expect(await subjects(OTHER)).toEqual(before);
    expect(await receipts(String(noConsent.payload['client_msg_id']))).toEqual([
      'queued',
      'suppressed',
    ]);
  });

  it('after unsubscribe no marketing mail is sent to that address; service mail still is', async () => {
    await optIn(CUSTOMER);
    await run(handler(), marketing(CUSTOMER, 'کمپین ۱'));
    const campaign = (await inbox(CUSTOMER)).find((message) => message.subject === 'کمپین ۱');
    // mailparser groups List-* headers into `list`.
    const list = campaign?.headers.get('list') as Record<string, { url?: string; name?: string }>;
    expect(list['unsubscribe-post']?.name).toBe('List-Unsubscribe=One-Click');
    const link = new URL(String(campaign?.text?.match(/https:\/\/\S+/u)?.[0]));
    expect(list['unsubscribe']?.url).toBe(link.toString());
    const path = `${link.pathname}${link.search}`;

    const forged = `${link.pathname}?t=${Buffer.from(OTHER).toString('base64url')}.${link.searchParams.get('t')?.split('.')[1]}`;
    expect((await app.inject({ method: 'POST', url: forged })).statusCode).toBe(404);
    const confirm = await app.inject({ method: 'GET', url: path });
    expect(confirm.statusCode).toBe(200);
    expect(confirm.body).toContain('<form method="post">');
    const consentsAfterGet = await pool.query(
      'SELECT count(*)::int AS n FROM cust.consent WHERE granted = false',
    );
    expect(consentsAfterGet.rows[0].n).toBe(0); // GET (link scanners) changes nothing

    const oneClick = {
      method: 'POST' as const,
      url: path,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'List-Unsubscribe=One-Click',
    };
    expect((await app.inject(oneClick)).statusCode).toBe(200);
    expect((await app.inject(oneClick)).statusCode).toBe(200);
    const optOuts = await pool.query(
      'SELECT address, evidence FROM cust.consent WHERE tenant_id = $1 AND granted = false',
      [tenant],
    );
    expect(optOuts.rows).toEqual([
      { address: CUSTOMER, evidence: { source: 'unsubscribe_link', account_id: account } },
    ]);

    const blocked = marketing(CUSTOMER, 'کمپین ۲');
    await run(handler(), blocked);
    await run(
      handler(),
      request({
        client_msg_id: randomUUID(),
        to: CUSTOMER,
        subject: 'رسید پرداخت',
        text: 'پرداخت ثبت شد',
      }),
    );
    expect(await receipts(String(blocked.payload['client_msg_id']))).toEqual([
      'queued',
      'suppressed',
    ]);
    const after = await subjects(CUSTOMER);
    expect(after).toContain('رسید پرداخت');
    expect(after).not.toContain('کمپین ۲');
  });
});
