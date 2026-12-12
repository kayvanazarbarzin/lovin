// Seed of the T-505 ad report integration test (not exported): the AT-15 ROI seed (roi.ts) plus
// leads of campaign Nowruz that arrived through ads — 111 and 112 with UTM source `yektanet`, 113
// with `tapsell` — and won deal 311 (6,000,000) of lead 112. The ad accounts, ad sets and figures
// are added through the API by the test itself.
import { recordAggregateId } from '@lavin/crm-adapter';
import type { TestIssuer } from '@lavin/test-kit';
import type pg from 'pg';
import { ids, seedRoi, tenant } from './roi.ts';

export { ids, people, tenant } from './roi.ts';

export async function seedAds(pool: pg.Pool, issuer: TestIssuer) {
  await seedRoi(pool, issuer);
  const record = (entity: string, id: string, fields: Record<string, unknown>) =>
    pool.query(
      `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, fields,
         created_at, changed_at) VALUES ($1, $2, $3, 1, $4, $5, $6, $6)`,
      [tenant, entity, id, ids.teamA, fields, '2027-01-21T08:00:00Z'],
    );
  await record('lead', '111', { status: 'new', campaign_id: ids.nowruz, utm_source: 'yektanet' });
  await record('lead', '112', {
    status: 'converted',
    campaign_id: ids.nowruz,
    utm_source: 'Yektanet',
  });
  await record('lead', '113', { status: 'new', campaign_id: ids.nowruz, utm_source: 'tapsell' });
  await record('deal', '311', {
    pipeline_key: 'b2b',
    pipeline_version: 1,
    stage: 'won',
    amount: 6_000_000,
    lead_id: recordAggregateId(tenant, 'lead', '112'),
  });
}
