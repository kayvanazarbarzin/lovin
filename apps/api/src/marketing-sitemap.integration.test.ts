// @integration — T-513 sitemap and keyword mapping (MKT-010) on a migrated DB with the real matrix,
// behind `feature.marketing.seo` (seed: test-support/seo.ts). The sitemap validates against the
// sitemap XSD (the JDK's validator) and lists only the public pages; closing a form removes its
// URL; above the per-file limit an index validates against the index XSD; one keyword on two
// pages warns on both; a page naming another page's keyword without a link gets a suggestion.
import { loadAccess } from '@lavin/authz';
import { isFeatureEnabled } from '@lavin/settings';
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { marketingRoutes } from './modules/marketing/index.ts';
import { sitemapDocument } from './modules/marketing/seo-sitemap.ts';
import { startMigratedDatabase } from './test-support/database.ts';
import { people, seedSeo, tenant } from './test-support/seo.ts';
import { startValidator } from './test-support/sitemap-validator.ts';

disableRyukOnWindows();
const WEB = 'https://crm.example.ir';
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let validator: Awaited<ReturnType<typeof startValidator>>;
let close: () => Promise<void>;
type Json = Record<string, unknown>;
const ids: Record<string, string> = {};

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  pool = started.pool;
  validator = await startValidator();
  const issuer = await createTestIssuer();
  await seedSeo(pool, issuer);
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
       activated_at) VALUES ('feature.marketing.seo', $1, 'prod', 'true', 1, 'active', $2, now())`,
    [tenant, people.managerA.id],
  );
  const forms = await pool.query<{ id: string; code: string }>(
    'SELECT id, code FROM mktg.lead_form WHERE tenant_id = $1',
    [tenant],
  );
  for (const row of forms.rows) ids[row.code] = row.id;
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
    modules: [marketingRoutes({ pool, audit, webUrl: WEB, tenantId: tenant })],
  });
  close = async () => {
    await app.close();
    await pool.end();
    await Promise.all([started.database.container.stop(), validator.stop()]);
  };
}, 300_000);

afterAll(async () => {
  await close?.();
});

async function send(who: TestPerson | null, line: string, body?: Json) {
  const [method, url] = line.split(' ') as ['GET' | 'PUT', string];
  const reply = await app.inject({
    method,
    url: '/api/v1' + url,
    headers: who?.headers ?? {},
    ...(body ? { payload: body } : {}),
  });
  return { status: reply.statusCode, text: reply.body, type: reply.headers['content-type'] };
}

const locs = (xml: string) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((m) => m[1]).sort();
const url = (code: string) => `${WEB}/f/${code}`;

describe('T-513 sitemap and keyword mapping', () => {
  it('serves a sitemap of the public pages only that validates against the XSD', async () => {
    const sitemap = await send(null, 'GET /public/marketing/sitemap.xml');
    expect([sitemap.status, sitemap.type]).toEqual([200, 'application/xml; charset=utf-8']);
    expect(await validator.validate('sitemap', sitemap.text)).toBe('valid');
    // The validator does refuse: a relative <loc> is not a sitemap address.
    const relative = sitemap.text.replaceAll(WEB, '');
    expect(await validator.validate('sitemap', relative)).toMatch(/cvc-/u);
    expect(locs(sitemap.text)).toEqual([url('AAAAAAAAAA'), url('BBBBBBBBBB'), url('DDDDDDDDDD')]);
    expect(sitemap.text).toMatch(/<lastmod>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00<\/lastmod>/u);
  });

  it('drops an unpublished page and splits above the limit with a valid index', async () => {
    await pool.query("UPDATE mktg.lead_form SET status = 'closed' WHERE id = $1", [
      ids['BBBBBBBBBB'],
    ]);
    const sitemap = await send(null, 'GET /public/marketing/sitemap.xml');
    expect(locs(sitemap.text)).toEqual([url('AAAAAAAAAA'), url('DDDDDDDDDD')]);
    const entries = ['a', 'b', 'c'].map((name) => ({
      loc: `${WEB}/f/${name}`,
      lastmod: new Date(),
    }));
    const index = sitemapDocument({ entries, base: WEB, page: null, maxUrls: 2 }) ?? '';
    expect(await validator.validate('siteindex', index)).toBe('valid');
    expect(locs(index)).toEqual([`${WEB}/sitemap.xml?page=1`, `${WEB}/sitemap.xml?page=2`]);
    const second = sitemapDocument({ entries, base: WEB, page: 2, maxUrls: 2 }) ?? '';
    expect(await validator.validate('sitemap', second)).toBe('valid');
    expect(sitemapDocument({ entries, base: WEB, page: 3, maxUrls: 2 })).toBeNull();
    expect((await send(null, 'GET /public/marketing/sitemap.xml?page=2')).status).toBe(404);
    await pool.query("UPDATE mktg.lead_form SET status = 'active' WHERE id = $1", [
      ids['BBBBBBBBBB'],
    ]);
  });

  it('warns of one keyword on two pages and suggests internal links', async () => {
    const put = (code: string, keywords: string[]) =>
      send(people.managerA, `PUT /marketing/seo/pages/${ids[code]}/keywords`, { keywords });
    expect((await put('AAAAAAAAAA', ['جشنواره  نوروز'])).status).toBe(200);
    expect((await put('BBBBBBBBBB', ['جشنواره نوروز', 'جوایز'])).status).toBe(200);
    const saved = await put('DDDDDDDDDD', ['ارسال رايگان']);
    const items = (JSON.parse(saved.text) as { items: Json[] }).items;
    const item = (code: string) => items.find((row) => row['url'] === url(code));
    expect(item('AAAAAAAAAA')).toEqual({
      lead_form_id: ids['AAAAAAAAAA'],
      url: url('AAAAAAAAAA'),
      keywords: ['جشنواره نوروز'],
      warnings: [{ keyword: 'جشنواره نوروز', urls: [url('BBBBBBBBBB')] }],
      suggestions: [{ keyword: 'ارسال رایگان', url: url('DDDDDDDDDD') }],
    });
    expect(item('BBBBBBBBBB')).toMatchObject({
      keywords: ['جشنواره نوروز', 'جوایز'],
      warnings: [{ keyword: 'جشنواره نوروز', urls: [url('AAAAAAAAAA')] }],
      suggestions: [],
    });
    expect(item('DDDDDDDDDD')).toMatchObject({ warnings: [], suggestions: [] });
  });

  it('follows campaign view and edit', async () => {
    const put = await send(
      people.analystA,
      `PUT /marketing/seo/pages/${ids['AAAAAAAAAA']}/keywords`,
      { keywords: ['x'] },
    );
    expect(put.status).toBe(403);
    const other = await send(people.managerB, 'GET /marketing/seo/keywords');
    expect(JSON.parse(other.text)).toEqual({ items: [] });
  });
});
