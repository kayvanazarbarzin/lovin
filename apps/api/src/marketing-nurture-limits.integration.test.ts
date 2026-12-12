// @integration — T-515 nurture caps, quiet hours, preferences and versions (MKT-011) on a migrated
// DB (seed: test-support/nurture.ts). A contact in three programs never gets more than the tenant
// cap (2 in 7 days) per channel; a message due in quiet hours waits for their end; publishing a new
// version leaves running enrolments on theirs; the preferred channel wins and a topic the consent
// does not cover is skipped.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { isFeatureEnabled } from '@lavin/settings';
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { marketingRoutes, runNurture } from './modules/marketing/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';
import { consent, ids, people, seedNurture, tenant } from './test-support/nurture.ts';

disableRyukOnWindows();
const WEB = 'https://crm.example.ir';
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
let manager: TestPerson;
type Json = Record<string, unknown>;
const MINUTE = 60_000;

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  pool = started.pool;
  const issuer = await createTestIssuer();
  await seedNurture(pool, issuer);
  manager = people.manager;
  await setting('feature.marketing.nurture', true);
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

function setting(key: string, value: unknown) {
  return pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
       activated_at) VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
    [key, tenant, JSON.stringify(value), people.manager.id],
  );
}

async function send(line: string, body?: Json) {
  const [method, url] = line.split(' ') as ['GET' | 'POST', string];
  const reply = await app.inject({
    method,
    url: '/api/v1' + url,
    headers: manager.headers,
    ...(body ? { payload: body } : {}),
  });
  return { status: reply.statusCode, body: reply.json() as Json };
}

const sendStep = (text: string, more: Json = {}) => ({
  type: 'send',
  channel: 'email',
  account_id: ids.account,
  text,
  ...more,
});

/** An active program with the steps and the contacts enrolled. */
async function program(steps: Json[], contacts: string[], more: Json = {}) {
  const created = await send('POST /marketing/nurture-programs', {
    business_unit_id: ids.unit,
    name: `برنامه ${randomUUID().slice(0, 6)}`,
    steps,
    ...more,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = String(created.body['id']);
  await send(`POST /marketing/nurture-programs/${id}/activate`);
  if (contacts.length)
    await send(`POST /marketing/nurture-programs/${id}/enrollments`, { contact_ids: contacts });
  return id;
}

const sentTo = async (contact: string) =>
  (
    await pool.query<{ payload: Json }>(
      `SELECT o.payload FROM evnt.outbox o JOIN mktg.nurture_enrollment e ON e.id = o.aggregate_id
        WHERE o.event_type = 'message.send.requested.v1' AND e.crm_contact_id = $1
        ORDER BY o.occurred_at, o.id`,
      [contact],
    )
  ).rows.map((row) => row.payload);
const run = (at: Date) => runNurture(pool, { webUrl: WEB, now: at });

/** Local "HH:MM" of `at` in Tehran shifted by `minutes`. */
const tehranClock = (at: Date, minutes: number) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Tehran',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(at.getTime() + minutes * MINUTE));

describe('T-515 nurture caps, quiet hours, preferences and versions', () => {
  it('keeps a contact in three programs under the cap per channel', async () => {
    for (const name of ['یک', 'دو', 'سه']) await program([sendStep(`پیام ${name}`)], ['804']);
    const now = new Date(Date.now() + MINUTE);
    await run(now);
    expect(await sentTo('804')).toHaveLength(2);
    const waiting = await pool.query<{ next_run_at: Date }>(
      `SELECT next_run_at FROM mktg.nurture_enrollment
        WHERE crm_contact_id = '804' AND status = 'active'`,
    );
    expect(waiting.rows).toHaveLength(1);
    expect(waiting.rows[0]?.next_run_at.getTime()).toBeGreaterThan(now.getTime());
    await run(new Date(now.getTime() + 2 * 60 * MINUTE));
    expect(await sentTo('804')).toHaveLength(2);
  });

  it('holds a message due in quiet hours until they end', async () => {
    const now = new Date(Date.now() + MINUTE);
    await setting('marketing.quiet_hours', {
      start: tehranClock(now, -60),
      end: tehranClock(now, 60),
    });
    await program([sendStep('پیام آرام')], ['801']);
    await run(now);
    expect(await sentTo('801')).toHaveLength(0);
    const held = await pool.query<{ next_run_at: Date }>(
      "SELECT next_run_at FROM mktg.nurture_enrollment WHERE crm_contact_id = '801'",
    );
    const end = held.rows[0]?.next_run_at.getTime() ?? 0;
    expect(Math.abs(end - (now.getTime() + 60 * MINUTE))).toBeLessThan(MINUTE);
    await run(new Date(end - MINUTE));
    expect(await sentTo('801')).toHaveLength(0);
    await run(new Date(end + MINUTE));
    expect(await sentTo('801')).toHaveLength(1);
    await pool.query("DELETE FROM conf.value WHERE key = 'marketing.quiet_hours'");
  });

  it('leaves running enrolments on their version when a new one is published', async () => {
    await consent('803', true);
    const id = await program([{ type: 'wait', hours: 1 }, sendStep('نسخهٔ یک')], ['802']);
    const now = new Date(Date.now() + MINUTE);
    await run(now);
    const published = await send(`POST /marketing/nurture-programs/${id}/versions`, {
      steps: [sendStep('نسخهٔ دو')],
    });
    expect(published.body).toMatchObject({ current_version: 2, steps: [{ text: 'نسخهٔ دو' }] });
    await send(`POST /marketing/nurture-programs/${id}/enrollments`, { contact_ids: ['803'] });
    const later = new Date(now.getTime() + 61 * MINUTE);
    for (const at of [later, later, later]) await run(at);
    expect((await sentTo('802')).map((payload) => payload['text'])).toEqual(['نسخهٔ یک']);
    expect((await sentTo('803')).map((payload) => payload['text'])).toEqual(['نسخهٔ دو']);
  });

  it('sends on the preferred channel and skips a topic the consent does not cover', async () => {
    const bale = String(
      (
        await pool.query<{ id: string }>(
          `INSERT INTO chnl.account (tenant_id, provider, alias, display_name)
           VALUES ($1, 'bale', $2, 'بله') RETURNING id`,
          [tenant, randomUUID()],
        )
      ).rows[0]?.id,
    );
    for (const id of ['805', '806'])
      await pool.query(
        `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, fields, changed_at)
         VALUES ($1, 'contact', $2, 1, $3, now())`,
        [tenant, id, { title: id, email: `${id}@example.ir` }],
      );
    const grant = (
      contact: string,
      more: { channel: string; address: string; topics?: string[]; preferred?: boolean },
    ) =>
      pool.query(
        `INSERT INTO cust.consent (tenant_id, crm_contact_id, purpose, channel, granted, evidence,
           address, topics, preferred) VALUES ($1, $2, 'marketing', $3, true, '{}', $4, $5, $6)`,
        [tenant, contact, more.channel, more.address, more.topics ?? null, more.preferred ?? false],
      );
    await grant('805', { channel: 'email', address: '805@example.ir', topics: ['sports'] });
    await grant('805', { channel: 'bale', address: '9805', preferred: true });
    await grant('806', { channel: 'email', address: '806@example.ir', topics: ['sports'] });
    const step = sendStep('خبر فناوری', { alternatives: [{ channel: 'bale', account_id: bale }] });
    await program([step], ['805', '806'], { topic: 'tech' });
    await run(new Date(Date.now() + MINUTE));
    expect(await sentTo('805')).toEqual([
      expect.objectContaining({ channel: 'bale', account_id: bale, chat_id: '9805' }),
    ]);
    expect(await sentTo('806')).toEqual([]);
    const skipped = await pool.query<{ reason: string }>(
      `SELECT l.reason FROM mktg.nurture_step_log l JOIN mktg.nurture_enrollment e
          ON e.id = l.enrollment_id WHERE e.crm_contact_id = '806'`,
    );
    expect(skipped.rows).toEqual([{ reason: 'topic_opt_out' }]);
  });
});
