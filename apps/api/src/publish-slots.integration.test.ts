// @integration — T-528 smart publishing (PRD §4 P1) on a migrated DB with the real matrix and the
// flag on: Telegram publications of unit A seeded at Tehran-local weekday/hour slots give the
// expected top slots by engagement rate (a slot under `min_samples` and unit B's better slot do not
// count), each at its next free occurrence (an hour that already has a scheduled publication moves
// to the following week); Bale with too few publications returns the default slots with the reason
// `not_enough_data`; a role without marketing analytics gets 403; with the flag off the route is 404.
import { randomBytes, randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { isFeatureEnabled, kekFromBytes, storeSecret } from '@lavin/settings';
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
import { marketingRoutes } from './modules/marketing/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const ZONE = 'Asia/Tehran';
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let stopDatabase: () => Promise<void>;
const people = {} as Record<'managerA' | 'managerB' | 'creatorA', TestPerson>;
const ids = { unitA: '', unitB: '', brand: '', telegram: '', bale: '' };
let takenAt = new Date(0);

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

/** A Tehran-local weekday/hour: `weeks` (1+) weeks back, or with 0 the next one after now. */
async function local(weekday: number, hour: number, weeks: number) {
  const { rows } = await pool.query<{ at: Date }>(
    `SELECT CASE WHEN $3 = 0 AND at <= now() THEN at + interval '7 days' ELSE at END AS at
       FROM (SELECT (today + make_interval(days => CASE WHEN $3 = 0
                      THEN ($1 - extract(dow FROM today)::int + 7) % 7
                      ELSE -((extract(dow FROM today)::int - $1 + 7) % 7) - 7 * $3 END,
                      hours => $2)) AT TIME ZONE $4 AS at
               FROM (SELECT date_trunc('day', now() AT TIME ZONE $4) AS today) t) a`,
    [weekday, hour, weeks, ZONE],
  );
  return rows[0]?.at ?? new Date(0);
}

async function seedOrg(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'sp', 'انتشار')", [
    tenant,
  ]);
  const unit = 'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id';
  ids.unitA = await one(unit, [tenant, 'واحد الف']);
  ids.unitB = await one(unit, [tenant, 'واحد ب']);
  const person = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  people.managerA = await person('marketing_manager', ids.unitA);
  people.managerB = await person('marketing_manager', ids.unitB);
  people.creatorA = await person('content_creator', ids.unitA);
  ids.brand = await one(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'لاوین') RETURNING id",
    [tenant, ids.unitA],
  );
  const kek = kekFromBytes(randomBytes(32));
  for (const provider of ['telegram', 'bale'] as const) {
    const name = `chnl.${provider}_news`;
    await storeSecret(pool, kek, { tenantId: tenant, name }, 'token');
    ids[provider] = await one(
      `INSERT INTO chnl.account (tenant_id, provider, alias, display_name, credential_ref,
         capabilities, status)
       SELECT $1, $2, $3, $2, id, '{}', 'active' FROM conf.secret_ref
        WHERE tenant_id = $1 AND name = $4 RETURNING id`,
      [tenant, provider, randomUUID(), name],
    );
  }
}

/** One publication of a one-version draft; `metrics` = its impressions and clicks at `at`. */
async function publication(input: {
  unit: string;
  account: string;
  at: Date;
  status: 'published' | 'scheduled';
  metrics?: [number, number];
}) {
  const owner = people.managerA.id;
  const draft = await one(
    `INSERT INTO cntn.draft (tenant_id, business_unit_id, brand_id, format, title, owner_id)
     VALUES ($1, $2, $3, 'caption', 'پست', $4) RETURNING id`,
    [tenant, input.unit, ids.brand, owner],
  );
  await pool.query(
    `INSERT INTO cntn.draft_version (draft_id, number, tenant_id, body, created_by)
     VALUES ($1, 1, $2, '{"blocks": []}', $3)`,
    [draft, tenant, owner],
  );
  const review = await one(
    `INSERT INTO cntn.review (tenant_id, draft_id, version_number, status, submitted_by)
     VALUES ($1, $2, 1, 'approved', $3) RETURNING id`,
    [tenant, draft, owner],
  );
  const published = input.status === 'published';
  const id = await one(
    `INSERT INTO cntn.publication (tenant_id, business_unit_id, review_id, draft_id, version_number,
       account_id, chat_id, status, method, provider_ref, requested_by, publish_at)
     VALUES ($1, $2, $3, $4, 1, $5, '@lavin_news', $6, $7, $8, $9, $10) RETURNING id`,
    [
      ...[tenant, input.unit, review, draft, input.account, input.status],
      ...[published ? 'native' : null, published ? 'msg-1' : null, owner, input.at],
    ],
  );
  for (const [metric, value] of [
    ['impressions', input.metrics?.[0]],
    ['clicks', input.metrics?.[1]],
  ] as const) {
    if (value === undefined) continue;
    await pool.query(
      `INSERT INTO mktg.content_metric (tenant_id, business_unit_id, publication_id, draft_id,
         account_id, chat_id, published_at, metric, value, source, fetched_at)
       VALUES ($1, $2, $3, $4, $5, '@lavin_news', $6, $7, $8, 'channel_api', now())`,
      [tenant, input.unit, id, draft, input.account, input.at, metric, value],
    );
  }
}

/** `count` weekly publications at a Tehran-local slot with the same impressions and clicks. */
async function slot(
  input: { unit: string; account: string; weekday: number; hour: number },
  count: number,
  metrics: [number, number],
) {
  for (let week = 1; week <= count; week += 1)
    await publication({
      ...input,
      at: await local(input.weekday, input.hour, week),
      status: 'published',
      metrics,
    });
}

async function seedMetrics() {
  const telegramA = { unit: ids.unitA, account: ids.telegram };
  await slot({ ...telegramA, weekday: 6, hour: 10 }, 3, [1000, 80]);
  await slot({ ...telegramA, weekday: 1, hour: 19 }, 3, [1000, 50]);
  await slot({ ...telegramA, weekday: 3, hour: 8 }, 3, [1000, 120]);
  await slot({ ...telegramA, weekday: 4, hour: 21 }, 2, [1000, 300]);
  await slot({ unit: ids.unitB, account: ids.telegram, weekday: 0, hour: 7 }, 3, [1000, 500]);
  await slot({ unit: ids.unitA, account: ids.bale, weekday: 2, hour: 9 }, 2, [1000, 100]);
  takenAt = await local(3, 8, 0);
  await publication({ ...telegramA, at: takenAt, status: 'scheduled' });
}

beforeAll(async () => {
  const started = await startMigratedDatabase(10);
  pool = started.pool;
  stopDatabase = () => started.database.container.stop().then(() => undefined);
  const issuer = await createTestIssuer();
  await seedOrg(issuer);
  await seedMetrics();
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
    modules: [marketingRoutes({ pool, audit, webUrl: 'http://localhost:3000' })],
  });
}, 900_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await stopDatabase?.();
});

const slots = (who: TestPerson, channel: string) =>
  app.inject({
    method: 'GET',
    url: `/api/v1/marketing/publish-slots?channel=${channel}`,
    headers: who.headers,
  });
const tehran = (iso: string) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: ZONE,
    weekday: 'short',
    hour: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return {
    weekday: days.indexOf(parts.find((part) => part.type === 'weekday')?.value ?? ''),
    hour: Number(parts.find((part) => part.type === 'hour')?.value),
  };
};

describe('T-528 best publication times', () => {
  it('is off until the feature flag is on', async () => {
    expect((await slots(people.managerA, 'telegram')).statusCode).toBe(404);
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
       VALUES ('feature.content.smart_publish', $1, 'prod', 'true', 1, 'active', $2)`,
      [tenant, people.managerA.id],
    );
  });

  it("ranks the unit's slots by engagement rate at their next free hour", async () => {
    const reply = await slots(people.managerA, 'telegram');
    expect(reply.statusCode).toBe(200);
    const body = reply.json();
    expect(body).toMatchObject({
      channel: 'telegram',
      time_zone: ZONE,
      source: 'data',
      reason: null,
      min_samples: 3,
    });
    expect(
      body.items.map((item: { weekday: number; hour: number; rate: number; samples: number }) => [
        item.weekday,
        item.hour,
        item.rate,
        item.samples,
      ]),
    ).toEqual([
      [3, 8, 0.12, 3],
      [6, 10, 0.08, 3],
      [1, 19, 0.05, 3],
    ]);
    for (const item of body.items) {
      expect(tehran(item.at)).toEqual({ weekday: item.weekday, hour: item.hour });
      expect(Date.parse(item.at)).toBeGreaterThan(Date.now());
    }
    expect(Date.parse(body.items[0].at)).toBe(takenAt.getTime() + 7 * 86_400_000);
    expect(body.items[0]).toMatchObject({ clicks: 360, impressions: 3000 });
    const other = (await slots(people.managerB, 'telegram')).json();
    expect(
      other.items.map((item: { weekday: number; hour: number }) => [item.weekday, item.hour]),
    ).toEqual([[0, 7]]);
  });

  it('thin data returns the default slots with the reason', async () => {
    const body = (await slots(people.managerA, 'bale')).json();
    expect(body).toMatchObject({ source: 'default', reason: 'not_enough_data' });
    expect(
      body.items.map(
        (item: { weekday: number; hour: number; rate: number | null; samples: number }) => [
          item.weekday,
          item.hour,
          item.rate,
          item.samples,
        ],
      ),
    ).toEqual([
      [6, 10, null, 0],
      [1, 12, null, 0],
      [3, 19, null, 0],
    ]);
  });

  it('needs marketing analytics', async () => {
    expect((await slots(people.creatorA, 'telegram')).statusCode).toBe(403);
  });
});
