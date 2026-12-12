// @integration — T-512 SEO audit of public pages (MKT-010) on a migrated DB with the real matrix,
// behind `feature.marketing.seo` (seed: test-support/seo.ts). The report lists exactly the seeded
// faults; a fixed page clears on re-run, also when the re-run comes from the change event; drafts
// and private pages are never audited; the public form answer carries the facts the audit checked.
import { loadAccess } from '@lavin/authz';
import { createEvent } from '@lavin/events';
import { isFeatureEnabled } from '@lavin/settings';
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { transaction } from './db.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { marketingRoutes, seoAuditConsumer } from './modules/marketing/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';
import { addVersions, block, GOOD_TEXT, ids, people, seedSeo, tenant } from './test-support/seo.ts';

disableRyukOnWindows();
const WEB = 'https://crm.example.ir';
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
type Json = Record<string, unknown>;

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  pool = started.pool;
  const issuer = await createTestIssuer();
  await seedSeo(pool, issuer);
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

async function send(who: TestPerson | null, line: string) {
  const [method, url] = line.split(' ') as ['GET' | 'POST', string];
  const reply = await app.inject({ method, url: '/api/v1' + url, headers: who?.headers ?? {} });
  return { status: reply.statusCode, body: reply.json() as Json };
}

/** URL → finding codes of the report. */
const findings = (report: Json) =>
  Object.fromEntries(
    (report['pages'] as Json[]).map((page) => [
      page['url'],
      (page['findings'] as Json[]).map((item) => item['code']),
    ]),
  );
const url = (code: string) => `${WEB}/f/${code}`;

describe('T-512 SEO audit', () => {
  it('stays off (404) until the tenant turns the flag on', async () => {
    const off = await send(people.managerA, 'GET /marketing/seo/audit');
    expect([off.status, off.body['code']]).toEqual([404, 'FEATURE_DISABLED']);
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
         activated_at) VALUES ('feature.marketing.seo', $1, 'prod', 'true', 1, 'active', $2, now())`,
      [tenant, people.managerA.id],
    );
  });

  it('lists exactly the seeded faults of the public pages only', async () => {
    const run = await send(people.managerA, 'POST /marketing/seo/audit');
    expect(run.status).toBe(200);
    expect(findings(run.body)).toEqual({
      [url('AAAAAAAAAA')]: [],
      [url('BBBBBBBBBB')]: ['link_broken', 'description_short', 'image_alt_missing'],
      [url('DDDDDDDDDD')]: ['description_missing', 'title_short', 'page_orphan'],
    });
    const pages = run.body['pages'] as Json[];
    expect(pages.find((page) => page['url'] === url('DDDDDDDDDD'))?.['title']).toBe('همایش');
    expect(pages.find((page) => page['url'] === url('AAAAAAAAAA'))?.['title']).toBe(
      'ثبت‌نام در جشنوارهٔ نوروزی فروشگاه',
    );
  });

  it('gives the public page the facts the audit checked', async () => {
    const form = await send(null, 'GET /public/marketing/forms/AAAAAAAAAA');
    expect(form.body['seo']).toMatchObject({
      title: 'ثبت‌نام در جشنوارهٔ نوروزی فروشگاه',
      description: GOOD_TEXT,
      canonical: url('AAAAAAAAAA'),
      lang: 'fa',
      hreflang: [{ lang: 'fa', href: url('AAAAAAAAAA') }, { lang: 'x-default' }],
      json_ld: { '@type': 'WebPage', url: url('AAAAAAAAAA'), inLanguage: 'fa' },
    });
  });

  it('clears a fixed page when its new version is approved (change event)', async () => {
    await addVersions(
      ids.drafts['faulty'] as string,
      [
        {
          blocks: [
            block('paragraph', GOOD_TEXT),
            block('paragraph', 'بازگشت به صفحهٔ نخست جشنواره: /f/AAAAAAAAAA'),
            block('image', 'تصویر جایزهٔ جشنواره'),
          ],
          approved: true,
        },
      ],
      2,
    );
    const event = createEvent({
      tenant_id: tenant,
      event_type: 'content.review.changed.v1',
      schema_version: 1,
      aggregate_type: 'review',
      aggregate_id: ids.drafts['faulty'] as string,
      aggregate_version: 2,
      correlation_id: '00000000-0000-4000-8000-000000000001',
      actor: { type: 'user', id: people.managerA.id },
      payload: {},
    });
    await transaction(pool, (tx) => seoAuditConsumer(WEB)(event, tx));
    const report = await send(people.managerA, 'GET /marketing/seo/audit');
    expect(findings(report.body)[url('BBBBBBBBBB')]).toEqual([]);
  });

  it('follows campaign view and edit', async () => {
    const analyst = await send(people.analystA, 'GET /marketing/seo/audit');
    expect((analyst.body['pages'] as Json[]).length).toBe(3);
    expect((await send(people.analystA, 'POST /marketing/seo/audit')).status).toBe(403);
    const other = await send(people.managerB, 'GET /marketing/seo/audit');
    expect(other.body).toEqual({ audited_at: null, pages: [] });
  });
});
