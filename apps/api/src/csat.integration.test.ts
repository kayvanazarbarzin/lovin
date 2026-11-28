// @integration — T-123 CSAT on a migrated DB: a closed phone case with a granted service consent
// gets exactly one survey through the consented channel (`message.send.requested.v1`); without a
// usable consent (none, withdrawn, other channel than the case's) nothing is sent; the customer's
// 1–5 reply from the asked address is stored once on the case.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseMatrix, seedMatrix } from '@lavin/authz';
import { createEvent, handleOnce, type EventHandler } from '@lavin/events';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { recordConsent } from './modules/consent/index.ts';
import { parseScore, recordCsatReply, requestCsat } from './modules/support/index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
let database: LavinDatabase;
let pool: pg.Pool;
let emailAccount: string;

async function insertAccount(provider: string) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO chnl.account (tenant_id, provider, alias, display_name, status)
     VALUES ($1, $2, $3, $2, 'active') RETURNING id`,
    [tenant, provider, randomUUID()],
  );
  return rows[0]?.id ?? '';
}

beforeAll(async () => {
  database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool({ ...database.app, max: 4 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'cs', 'رضایت')", [tenant]);
  await syncDefinitions(pool, CATALOG);
  emailAccount = await insertAccount('email');
  // Only an email sending account: Bale surveys are skipped with `no_account`.
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('notify.email_account', $1, 'prod', $2, 1, 'active', $3)`,
    [tenant, JSON.stringify(emailAccount), randomUUID()],
  );
}, 300_000);

afterAll(async () => {
  await pool?.end();
  await database?.container.stop();
});

const consent = (input: {
  channel: string;
  address: string;
  granted?: boolean;
  contact?: string;
}) =>
  recordConsent(pool, {
    tenantId: tenant,
    purpose: 'service',
    channel: input.channel,
    granted: input.granted ?? true,
    evidence: { call_id: randomUUID() },
    address: input.address,
    crmContactId: input.contact ?? null,
  });

async function closedCase(input: { source: string; consentId?: string; contact?: string }) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO care.ticket (tenant_id, title, source, status, closed_at, consent_id, crm_contact_id)
     VALUES ($1, 'شکایت', $2, 'closed', now(), $3, $4) RETURNING id`,
    [tenant, input.source, input.consentId ?? null, input.contact ?? null],
  );
  return rows[0]?.id ?? '';
}

function deliver(consumer: string, handler: EventHandler, event: ReturnType<typeof createEvent>) {
  return handleOnce({ pool, consumer, handler }, event);
}

const closedEvent = (caseId: string) =>
  createEvent({
    tenant_id: tenant,
    event_type: 'case.closed.v1',
    schema_version: 1,
    aggregate_type: 'case',
    aggregate_id: caseId,
    aggregate_version: 2,
    correlation_id: randomUUID(),
    actor: { type: 'user', id: randomUUID() },
    payload: { case_id: caseId },
  });

async function survey(caseId: string) {
  const event = closedEvent(caseId);
  expect(await deliver('support-csat', requestCsat(), event)).toBe(true);
  // The same event redelivered, and a second close event, add nothing.
  expect(await deliver('support-csat', requestCsat(), event)).toBe(false);
  await deliver('support-csat', requestCsat(), closedEvent(caseId));
  const request = await pool.query<{ id: string; status: string; skip_reason: string | null }>(
    'SELECT id, status, skip_reason FROM care.csat_request WHERE ticket_id = $1',
    [caseId],
  );
  const sends = await pool.query<{ payload: Record<string, unknown> }>(
    `SELECT payload FROM evnt.outbox WHERE event_type = 'message.send.requested.v1'
       AND aggregate_id = ANY($1)`,
    [request.rows.map((row) => row.id)],
  );
  expect(request.rows).toHaveLength(1);
  return { request: request.rows[0], sends: sends.rows.map((row) => row.payload) };
}

async function reply(address: string, body: string) {
  const { rows } = await pool.query<{ id: string }>(
    `WITH conversation AS (
       INSERT INTO chnl.conversation (tenant_id, account_id, external_chat_id) VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, account_id, external_chat_id) DO UPDATE SET last_message_at = now()
       RETURNING id)
     INSERT INTO chnl.message (tenant_id, conversation_id, account_id, direction, external_message_id,
       author_type, author_id, body)
     SELECT $1, id, $2, 'in', $4, 'contact', $3, $5 FROM conversation RETURNING id`,
    [tenant, emailAccount, address, randomUUID(), body],
  );
  const messageId = rows[0]?.id ?? '';
  const event = createEvent({
    tenant_id: tenant,
    event_type: 'message.received.v1',
    schema_version: 1,
    aggregate_type: 'message',
    aggregate_id: messageId,
    aggregate_version: 1,
    correlation_id: randomUUID(),
    actor: { type: 'service', id: 'channel-gateway' },
    payload: { account_id: emailAccount, provider: 'email' },
  });
  expect(await deliver('support-csat-reply', recordCsatReply(), event)).toBe(true);
}

const csatOf = async (caseId: string) =>
  (
    await pool.query<{ csat: number | null }>('SELECT csat FROM care.ticket WHERE id = $1', [
      caseId,
    ])
  ).rows[0]?.csat ?? null;

describe('CSAT after close (T-123)', () => {
  it('closed phone case with email consent → one survey by email; the 1–5 reply is stored', async () => {
    const address = 'customer@example.test';
    const caseId = await closedCase({
      source: 'phone',
      consentId: await consent({ channel: 'email', address }),
    });
    const { request, sends } = await survey(caseId);
    expect(request?.status).toBe('requested');
    expect(sends).toEqual([
      expect.objectContaining({
        channel: 'email',
        account_id: emailAccount,
        to: address,
        purpose: 'service',
        client_msg_id: request?.id,
        subject: expect.stringContaining('نظرسنجی رضایت'),
      }),
    ]);
    await reply(address, 'ممنون از پیگیری'); // not a score
    await reply('someone-else@example.test', '1'); // not the asked address
    expect(await csatOf(caseId)).toBeNull();
    await reply(address, '۴\r\n\r\n> پرونده شما بسته شد.');
    expect(await csatOf(caseId)).toBe(4);
    await reply(address, '1'); // survey already answered
    expect(await csatOf(caseId)).toBe(4);
    const audit = await pool.query(
      "SELECT 1 FROM logs.audit_event WHERE action = 'support.case.csat' AND entity_id = $1",
      [caseId],
    );
    expect(audit.rowCount).toBe(1);
  });

  it('without a usable consent nothing is sent', async () => {
    const contact = randomUUID();
    const cases = {
      none: await closedCase({ source: 'phone' }),
      withdrawn: await closedCase({ source: 'phone', contact }),
      otherChannel: await closedCase({
        source: 'email',
        consentId: await consent({ channel: 'bale', address: '424242' }),
      }),
    };
    await consent({ channel: 'email', address: 'gone@example.test', contact });
    await consent({ channel: 'email', address: 'gone@example.test', contact, granted: false });
    for (const caseId of Object.values(cases)) {
      const { request, sends } = await survey(caseId);
      expect(request).toMatchObject({ status: 'skipped', skip_reason: 'no_consent' });
      expect(sends).toEqual([]);
    }
  });

  it('a consented channel without a sending account is skipped, not sent', async () => {
    const caseId = await closedCase({
      source: 'phone',
      consentId: await consent({ channel: 'bale', address: '515151' }),
    });
    const { request, sends } = await survey(caseId);
    expect(request).toMatchObject({ status: 'skipped', skip_reason: 'no_account' });
    expect(sends).toEqual([]);
  });

  it('parses only a lone 1–5 digit on the first line', () => {
    expect(parseScore('۵')).toBe(5);
    expect(parseScore(' 3 \nthanks')).toBe(3);
    expect(parseScore('6')).toBeNull();
    expect(parseScore('35')).toBeNull();
    expect(parseScore(null)).toBeNull();
  });
});
