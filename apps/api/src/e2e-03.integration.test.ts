// @integration — E2E-03 acceptance (T-332, PRD §17): idea → brief + approved Brand Core → draft for
// a campaign → AI variant on the local model (real AI gateway + Ollama), accepted by a person →
// brandguard with the local tone model → reviewer and brand manager approve on the board →
// scheduled → Bale native post with its receipt and Rubika manual handoff with evidence → content
// metrics with provenance. Real engines: migrated DB, Flowable 7.2 + BPM-CONTENT-01; every event is
// delivered twice. No step may report success without a receipt or evidence. The trace ids,
// receipts and evidence of the run go to test-results/e2e-03-evidence.json for
// docs/acceptance-evidence/E2E-03.md.
import { mkdir, writeFile } from 'node:fs/promises';
import { disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collectContentMetrics } from './modules/marketing/index.ts';
import { activatePrompt } from './test-support/assist.ts';
import { startPublishStack } from './test-support/publish.ts';

disableRyukOnWindows();
let t: Awaited<ReturnType<typeof startPublishStack>>;
let people: typeof t.stack.people;
const ids = { brief: '', idea: '', campaign: '', draft: '' };
const evidence: Record<string, unknown> = {};
const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();

const SECTIONS = {
  audience: 'مدیران فروش شرکت‌های کوچک',
  value_proposition: 'CRM فارسی ساده که روی سرور خود شرکت اجرا می‌شود',
  personality: 'صمیمی و دقیق',
  tone: 'رسمی و گرم',
  key_messages: ['لاوین CRM فارسی و خودمیزبان است.'],
  pillars: ['سادگی', 'حریم خصوصی'],
  colours: [],
  logo_asset_id: null,
  words: { allowed: ['لاوین'], forbidden: ['ارزان'] },
  ctas: ['همین امروز دمو بگیرید'],
  legal_requirements: [],
  red_lines: ['مقایسه با رقبا'],
  sources: [],
};
const VARIANT_PROMPT =
  'تو نویسنده‌ی محتوای برند هستی. یک کپشن کوتاه فارسی (حداکثر سه جمله) بنویس. در جمله‌ی اول بگو ' +
  'لاوین چیست و شماره‌ی منبع را مثل [1] بیاور. فقط متن کپشن را بنویس.';
const TONE_PROMPT =
  'تو داور لحن برند هستی. متن را با شخصیت، لحن و خط قرمزهای برند مقایسه کن. فقط JSON ' +
  '{"verdict":"pass|warn|fail","reasons":["..."]} بنویس؛ fail فقط وقتی متن آشکارا خلاف برند است.';

const post = (who: TestPerson, url: string, payload: object = {}, ifMatch?: string) =>
  t.call(who, { method: 'POST', url, payload, ...(ifMatch ? { ifMatch } : {}) });
const get = async (who: TestPerson, url: string) =>
  (await t.call(who, { method: 'GET', url })).json() as Record<string, unknown>;

beforeAll(async () => {
  t = await startPublishStack([], { ai: true });
  people = t.stack.people;
  await t.stack.pool.query(
    `INSERT INTO cntn.brand_core_version (tenant_id, business_unit_id, brand_id, number, sections,
       status, created_by, approved_by, approved_at)
     VALUES ($1, $2, $3, 1, $4, 'approved', $5, $6, now())`,
    [
      t.stack.tenant,
      t.stack.units.a,
      t.stack.brand,
      SECTIONS,
      people.managerA.id,
      people.approverA.id,
    ],
  );
  await activatePrompt(t.stack, 'content.variants', VARIANT_PROMPT);
  await activatePrompt(t.stack, 'content.brandguard.tone', TONE_PROMPT);
}, 900_000);

afterAll(async () => {
  await mkdir('test-results', { recursive: true });
  await writeFile('test-results/e2e-03-evidence.json', JSON.stringify(evidence, null, 1));
  await t?.stop();
}, 120_000);

describe('E2E-03: idea to publish on Bale and Rubika', () => {
  it('1. an idea of the bank is tied to a brief of the brand and becomes the campaign draft', async () => {
    const { managerA } = people;
    const brief = await post(managerA, '/briefs', {
      brand_id: t.stack.brand,
      title: 'معرفی لاوین در بله و روبیکا',
    });
    expect(brief.statusCode, brief.body).toBe(201);
    ids.brief = String(brief.json()['id']);
    const idea = await post(managerA, '/ideas', {
      brand_id: t.stack.brand,
      brief_id: ids.brief,
      body: 'معرفی لاوین به مدیران فروش: CRM فارسی روی سرور خود شرکت',
    });
    expect(idea.statusCode, idea.body).toBe(201);
    expect(idea.json()).toMatchObject({ brief_id: ids.brief });
    ids.idea = String(idea.json()['id']);
    const period = { starts_at: at(-1), ends_at: at(60) };
    const workspace = await post(managerA, '/marketing/workspaces', {
      business_unit_id: t.stack.units.a,
      name: 'معرفی لاوین',
      ...period,
    });
    expect(workspace.statusCode, workspace.body).toBe(201);
    const campaign = await post(managerA, '/campaigns', {
      workspace_id: workspace.json()['id'],
      name: 'کمپین معرفی',
      ...period,
    });
    expect(campaign.statusCode, campaign.body).toBe(201);
    ids.campaign = String(campaign.json()['id']);
    const batch = await post(managerA, '/drafts/batch', {
      campaign_id: ids.campaign,
      format: 'caption',
      idea_ids: [ids.idea],
    });
    expect(batch.statusCode, batch.body).toBe(201);
    const [draft] = batch.json()['items'] as Record<string, unknown>[];
    expect(draft).toMatchObject({
      brief_id: ids.brief,
      campaign_id: ids.campaign,
      idea_id: ids.idea,
    });
    ids.draft = String(draft?.['id']);
  }, 120_000);

  it('2. the local model writes a variant with provenance; the writer accepts it', async () => {
    const { managerA } = people;
    const variant = await post(managerA, `/drafts/${ids.draft}/variants`, { count: 1 });
    expect(variant.statusCode, variant.body).toBe(201);
    const [version] = variant.json()['versions'] as {
      number: number;
      ai: Record<string, unknown>;
    }[];
    expect(version?.ai).toMatchObject({
      prompt_key: 'content.variants',
      prompt_version: 1,
      brand_core_version: 1,
    });
    expect(String(version?.ai['model_version'])).not.toBe('');
    evidence['variant'] = { version: version?.number, ...version?.ai };
    const draft = await get(managerA, `/drafts/${ids.draft}`);
    const early = await post(managerA, `/drafts/${ids.draft}/submit`, {}, `"${draft['version']}"`);
    expect(early.json()).toMatchObject({ code: 'AI_VERSION_NOT_ACCEPTED' });
    const accepted = await post(
      managerA,
      `/drafts/${ids.draft}/versions/${version?.number}/rollback`,
      {},
      `"${draft['version']}"`,
    );
    expect(accepted.statusCode, accepted.body).toBe(201);
  }, 600_000);

  it('3. brandguard with the local tone model, then review and brand manager approval', async () => {
    const { managerA, manager2A, approverA } = people;
    const draft = await get(managerA, `/drafts/${ids.draft}`);
    const submit = await post(managerA, `/drafts/${ids.draft}/submit`, {}, `"${draft['version']}"`);
    expect(submit.statusCode, submit.body).toBe(202);
    await t.stack.settle();
    const [check] = (await get(approverA, `/drafts/${ids.draft}/brandguard`))['items'] as {
      version_number: number;
      status: string;
      checks: { key: string; status: string }[];
      rubric: Record<string, unknown> | null;
    }[];
    expect(check?.version_number).toBe(draft['current_version']);
    expect(check?.status).not.toBe('fail');
    expect(check?.checks.find((item) => item.key === 'forbidden_words')?.status).toBe('pass');
    expect(check?.rubric).toMatchObject({
      prompt_key: 'content.brandguard.tone',
      prompt_version: 1,
    });
    evidence['brandguard'] = check;
    const steps = [
      [manager2A, 'بازبینی محتوا', 'reviewed', undefined],
      [approverA, 'تأیید برند و حقوقی', 'approved', undefined],
      [managerA, 'زمان‌بندی انتشار', 'scheduled', { publish_at: at(10) }],
    ] as const;
    for (const [who, title, column, form] of steps) {
      const card = await t.openCard(who, ids.draft, title);
      expect((await t.move(who, card, column, form)).statusCode).toBe(200);
      await t.stack.settle();
    }
    expect((await t.review(ids.draft))?.status).toBe('scheduled');
  }, 600_000);

  it('4. Bale posts natively with a receipt; Rubika waits for a person with evidence', async () => {
    const { managerA } = people;
    const bale = { account_id: t.accounts.bale, chat_id: '@lavin_news' };
    const rubika = { account_id: t.accounts.rubika, chat_id: '@lavin_rubika' };
    expect((await t.target(managerA, ids.draft, bale)).statusCode).toBe(201);
    expect((await t.target(managerA, ids.draft, rubika)).statusCode).toBe(201);
    const publish = await t.openCard(managerA, ids.draft, 'انتشار');
    expect((await t.move(managerA, publish, 'published')).json()).toMatchObject({
      detail: 'publication_pending',
    });
    await t.timeHasCome(ids.draft);
    expect(await t.job()).toBe(true);
    await t.stack.settle(); // the worker's Bale sender
    expect(await t.job()).toBe(true);
    const all = await t.publications(ids.draft);
    const native = all.find((item) => item.method === 'native');
    const manual = all.find((item) => item.method === 'manual');
    expect(t.bale.postsTo('@lavin_news')).toHaveLength(1);
    expect(native).toMatchObject({ status: 'published', evidence: null });
    expect(native?.provider_ref).toMatch(/^70\d\d$/u);
    expect(manual).toMatchObject({
      status: 'awaiting_manual',
      error: 'UNSUPPORTED_CAPABILITY: channel_post',
    });
    expect((await t.review(ids.draft))?.status).toBe('scheduled'); // not done without evidence
    const link = { url: 'https://rubika.ir/lavin_rubika/1' };
    const given = await t.evidence(managerA, manual?.id ?? '', link);
    expect(given.statusCode, given.body).toBe(200);
    expect(given.json()).toMatchObject({ status: 'published', evidence: { url: link.url } });
    await t.stack.settle();
    expect((await t.review(ids.draft))?.status).toBe('exported');
    evidence['bale'] = { publication: native?.id, receipt: native?.provider_ref };
    evidence['rubika'] = { publication: manual?.id, task: manual?.task_id, evidence: link.url };
  }, 600_000);

  it('5. metrics carry their source, or say why they are unknown; nothing is invented', async () => {
    await t.stack.pool.query(
      `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, fields, changed_at)
       VALUES ($1, 'lead', '9001', 1, $2, now())`,
      [t.stack.tenant, { status: 'new', campaign_id: ids.campaign, utm_source: 'bale' }],
    );
    await collectContentMetrics({ pool: t.stack.pool, tenantId: t.stack.tenant });
    const reply = await t.call(people.managerA, {
      method: 'GET',
      url: `/marketing/content-metrics?draft_id=${ids.draft}`,
    });
    expect(reply.statusCode, reply.body).toBe(200);
    const items = reply.json()['items'] as { metrics: Record<string, Record<string, unknown>> }[];
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.metrics['impressions']).toMatchObject({
        status: 'unknown',
        reason: 'channel_statistics_unavailable',
      });
      expect(item.metrics['clicks']).toMatchObject({ status: 'unknown', reason: 'no_short_link' });
      expect(item.metrics['leads']).toMatchObject({ status: 'known', value: 1, source: 'crm' });
      for (const metric of Object.values(item.metrics))
        expect(metric['status'] === 'known' ? metric['source'] : metric['reason']).toBeTruthy();
    }
    evidence['metrics'] = items;
  }, 120_000);
});
