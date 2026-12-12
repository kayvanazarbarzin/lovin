// @integration — T-527 AI suggestions for campaigns and brand (AI-009) on the real AI gateway and the
// real local model (Ollama qwen2.5:7b + bge-m3). A campaign suggestion is stored as a draft with its
// provenance and changes nothing; rejecting it leaves nothing; accepting it creates the campaign's
// touchpoints with AI content drafts that cannot enter review (so cannot be published) until a
// person saves their own version. A brand voice suggestion is a draft Brand Core version that its
// author cannot approve. Access: no edit permission = 403, another unit = 404. The golden sets
// shipped for both prompts import as EVAL suites.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  type TestPerson,
} from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contentRoutes } from './modules/content/index.ts';
import { evalRoutes } from './modules/eval/index.ts';
import { gatewayEmbedder } from './modules/knowledge/index.ts';
import { marketingRoutes } from './modules/marketing/index.ts';
import { startAssistStack, type AssistStack } from './test-support/assist.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
let stack: AssistStack;
const people = {} as Record<'manager' | 'approver' | 'admin' | 'viewer' | 'outsider', TestPerson>;
const ids = { unit: '', brand: '', campaign: '', segment: '', prompt: '' };
const CHANNELS = ['bale', 'rubika', 'telegram', 'email', 'sms', 'instagram', 'website'];
const STARTS = '2027-02-01T08:00:00.000Z';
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
  red_lines: [],
  sources: [],
};
const PLAN_PROMPT =
  'تو برنامه‌ریز کمپین بازاریابی هستی. فقط خط‌های برنامه را بنویس، هر گام در یک خط دقیقاً به شکل: ' +
  'channel | day | segment code or - | پیام کوتاه فارسی. channel یکی از کانال‌های داده‌شده به انگلیسی ' +
  'و day یک عدد صحیح است. هیچ متن دیگری ننویس.';
const VOICE_PROMPT =
  'تو مشاور لحن برند هستی. فقط این خط‌ها را بنویس: «tone | ...»، «personality | ...» و یک تا سه خط ' +
  '«cta | ...». متن‌ها فارسی و کوتاه باشند. هیچ متن دیگری ننویس.';

const send = (who: TestPerson, url: string, payload?: object, headers: object = {}) =>
  stack.app.inject({
    method: payload === undefined ? 'GET' : 'POST',
    url: `/api/v1${url}`,
    headers: { ...who.headers, ...headers },
    ...(payload === undefined ? {} : { payload }),
  });

async function activate(key: string, body: string) {
  const { rows } = await stack.pool.query<{ id: string }>(
    `INSERT INTO aiml.prompt_version
       (tenant_id, prompt_key, version, body, model_ref, params, status, created_by, approved_by)
     VALUES ($1, $2, 1, $3, 'chat', '{"max_tokens":400,"temperature":0}', 'active',
             gen_random_uuid(), gen_random_uuid()) RETURNING id`,
    [stack.tenant, key, body],
  );
  return rows[0]?.id ?? '';
}

async function seed() {
  const one = async (sql: string, values: unknown[]) =>
    String((await stack.pool.query<{ id: string }>(sql, values)).rows[0]?.id);
  ids.unit = await one('SELECT id FROM orgs.business_unit WHERE tenant_id = $1', [stack.tenant]);
  const other = await one(
    "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'دو') RETURNING id",
    [stack.tenant],
  );
  const person = (role: string, unit = ids.unit) =>
    createPerson(stack.pool, issuer, {
      tenantId: stack.tenant,
      role,
      businessUnitId: unit,
      scope: { type: 'business_unit', id: unit },
    });
  people.manager = await person('marketing_manager');
  people.approver = await person('brand_approver');
  people.admin = await person('ai_admin');
  people.viewer = await person('viewer');
  people.outsider = await person('marketing_manager', other);
  ids.brand = await one(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'لاوین') RETURNING id",
    [stack.tenant, ids.unit],
  );
  await stack.pool.query(
    `INSERT INTO cntn.brand_core_version (tenant_id, business_unit_id, brand_id, number, sections,
       status, created_by, approved_by, approved_at)
     VALUES ($1, $2, $3, 1, $4, 'approved', $5, $6, now())`,
    [stack.tenant, ids.unit, ids.brand, SECTIONS, people.manager.id, people.approver.id],
  );
  const workspace = await one(
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
     VALUES ($1, $2, 'بهار', $3, '2027-01-01', '2027-06-01') RETURNING id`,
    [stack.tenant, ids.unit, people.manager.id],
  );
  ids.campaign = await one(
    `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, owner_id, name, objective,
       starts_at, ends_at)
     VALUES ($1, $2, $3, $4, 'معرفی نسخه جدید', 'درخواست دمو از مدیران فروش', $5,
       $5::timestamptz + interval '14 days') RETURNING id`,
    [stack.tenant, ids.unit, workspace, people.manager.id, STARTS],
  );
  const segment = await send(people.manager, '/marketing/segments', {
    business_unit_id: ids.unit,
    name: 'مدیران فروش تلگرام',
    channel: 'telegram',
    definition: { match: 'all', rules: [] },
  });
  expect(segment.statusCode).toBe(201);
  ids.segment = String(segment.json().segment_version_id);
}

beforeAll(async () => {
  stack = await startAssistStack(issuer, ({ pool, audit, gateway }) => {
    const ai = { gateway, embed: gatewayEmbedder(gateway) };
    return [
      contentRoutes({ pool, audit, ...ai }),
      marketingRoutes({ pool, audit, webUrl: 'http://localhost:3000', ai }),
      evalRoutes({ pool, audit }),
    ];
  });
  await seed();
  const off = await suggest(); // `feature.ai.suggestions` is off by default (T-501)
  expect([off.statusCode, off.json().code]).toEqual([404, 'FEATURE_DISABLED']);
  await stack.pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
       activated_at) VALUES ('feature.ai.suggestions', $1, 'prod', 'true', 1, 'active', $2, now())`,
    [stack.tenant, people.manager.id],
  );
  ids.prompt = await activate('marketing.campaign_plan', PLAN_PROMPT);
  await activate('content.brand_voice', VOICE_PROMPT);
}, 900_000);

afterAll(async () => {
  await stack?.stop();
}, 120_000);

const suggest = () =>
  send(people.manager, `/campaigns/${ids.campaign}/suggestions`, {
    brand_id: ids.brand,
    brief: 'معرفی گزارش‌های تازه فروش لاوین به مدیران فروش و دعوت به دمو',
  });
const counts = async () => {
  const { rows } = await stack.pool.query<{ touchpoints: number; drafts: number }>(
    `SELECT (SELECT count(*) FROM mktg.touchpoint WHERE campaign_id = $1)::int AS touchpoints,
            (SELECT count(*) FROM cntn.draft WHERE campaign_id = $1)::int AS drafts`,
    [ids.campaign],
  );
  return rows[0];
};

describe('T-527 campaign suggestions on the real local model', () => {
  it('stores a draft with provenance; rejecting it leaves nothing', async () => {
    const reply = await suggest();
    expect(reply.statusCode).toBe(201);
    const body = reply.json();
    expect(body.status).toBe('draft');
    expect(body.steps.length).toBeGreaterThan(0);
    for (const step of body.steps) {
      expect(CHANNELS).toContain(step.channel);
      expect(step.day).toBeGreaterThanOrEqual(0);
      expect(step.day).toBeLessThanOrEqual(14);
      expect(step.text.length).toBeGreaterThan(0);
      expect(step.text).not.toContain('ارزان');
      if (step.segment_version_id) expect(step.channel).toBe('telegram');
    }
    expect(body.ai).toMatchObject({
      prompt_key: 'marketing.campaign_plan',
      prompt_version: 1,
      brand_core_version: 1,
    });
    expect(body.ai.model_version).toMatch(/qwen/u);
    const trace = await stack.pool.query(
      'SELECT prompt_version_id FROM aiml.response_trace WHERE id = $1',
      [body.ai.trace_id],
    );
    expect(trace.rows[0].prompt_version_id).toBe(ids.prompt);
    expect(await counts()).toEqual({ touchpoints: 0, drafts: 0 });

    const rejected = await send(
      people.manager,
      `/campaigns/${ids.campaign}/suggestions/${body.id}/reject`,
      {},
    );
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json().suggestion.status).toBe('rejected');
    expect(await counts()).toEqual({ touchpoints: 0, drafts: 0 });
    const again = await send(
      people.manager,
      `/campaigns/${ids.campaign}/suggestions/${body.id}/accept`,
      {},
    );
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('SUGGESTION_DECIDED');
  }, 600_000);

  it('accepting creates the steps; their AI drafts are refused for review until a person accepts them', async () => {
    const created = (await suggest()).json();
    const outsider = await send(
      people.outsider,
      `/campaigns/${ids.campaign}/suggestions/${created.id}/accept`,
      {},
    );
    expect(outsider.statusCode).toBe(404);
    const reply = await send(
      people.manager,
      `/campaigns/${ids.campaign}/suggestions/${created.id}/accept`,
      {},
    );
    expect(reply.statusCode).toBe(200);
    const body = reply.json();
    expect(body.suggestion).toMatchObject({ status: 'accepted', decided_by: people.manager.id });
    expect(body.touchpoint_ids).toHaveLength(created.steps.length);
    expect(await counts()).toEqual({
      touchpoints: created.steps.length,
      drafts: created.steps.length,
    });
    const { rows } = await stack.pool.query(
      `SELECT t.channel, t.scheduled_at, t.segment_version_id, t.status, v.ai
         FROM mktg.touchpoint t JOIN cntn.draft d ON d.id = t.content_draft_id
         JOIN cntn.draft_version v ON v.draft_id = d.id AND v.number = d.current_version
        WHERE t.id = ANY($1) ORDER BY array_position($1::uuid[], t.id)`,
      [body.touchpoint_ids],
    );
    rows.forEach((row, index) => {
      const step = created.steps[index];
      expect(row.channel).toBe(step.channel);
      expect(row.scheduled_at.getTime()).toBe(Date.parse(STARTS) + step.day * 86_400_000);
      expect(row.segment_version_id).toBe(step.segment_version_id);
      expect(row.ai).toMatchObject({
        prompt_key: 'marketing.campaign_plan',
        trace_id: created.ai.trace_id,
      });
    });

    const draftId = body.draft_ids[0];
    const draft = (await send(people.manager, `/drafts/${draftId}`)).json();
    const submit = await send(
      people.manager,
      `/drafts/${draftId}/submit`,
      {},
      { 'if-match': `"${draft.version}"` },
    );
    expect(submit.statusCode).toBe(409);
    expect(submit.json().code).toBe('AI_VERSION_NOT_ACCEPTED');
  }, 600_000);

  it('refuses callers without edit permission or outside the unit', async () => {
    const payload = { brand_id: ids.brand, brief: 'آزمون' };
    const viewer = await send(people.viewer, `/campaigns/${ids.campaign}/suggestions`, payload);
    expect(viewer.statusCode).toBe(403);
    const outsider = await send(people.outsider, `/campaigns/${ids.campaign}/suggestions`, payload);
    expect(outsider.statusCode).toBe(404);
    const list = (await send(people.manager, `/campaigns/${ids.campaign}/suggestions`)).json();
    expect(list.items.map((item: { status: string }) => item.status).sort()).toEqual([
      'accepted',
      'rejected',
    ]);
  });

  it('a brand voice suggestion is a draft core version its author cannot approve', async () => {
    const reply = await send(people.manager, `/brands/${ids.brand}/core/voice-suggestion`, {});
    expect(reply.statusCode).toBe(201);
    const version = reply.json();
    expect(version).toMatchObject({ status: 'draft', number: 2 });
    expect(version.ai).toMatchObject({ prompt_key: 'content.brand_voice', brand_core_version: 1 });
    expect(version.sections.pillars).toEqual(SECTIONS.pillars);
    expect(version.sections.words).toEqual(SECTIONS.words);
    const approve = await send(
      people.manager,
      `/brands/${ids.brand}/core/versions/${version.id}/approve`,
      {},
    );
    expect(approve.statusCode).toBe(409);
    expect(approve.json().code).toBe('SECOND_APPROVER_REQUIRED');
    const { rows } = await stack.pool.query(
      "SELECT number FROM cntn.brand_core_version WHERE brand_id = $1 AND status = 'approved'",
      [ids.brand],
    );
    expect(rows).toEqual([{ number: 1 }]);
  }, 600_000);

  it('the golden sets for both prompts import as EVAL suites', async () => {
    for (const [key, file, cases] of [
      ['marketing-campaign-plan', 'marketing-campaign-plan.csv', 4],
      ['content-brand-voice', 'content-brand-voice.csv', 2],
    ] as const) {
      const suite = await send(people.admin, '/eval/suites', {
        key,
        name: key,
        business_unit_id: ids.unit,
      });
      expect(suite.statusCode).toBe(201);
      const csv = await readFile(resolve(import.meta.dirname, '../../../docs/eval', file), 'utf8');
      const imported = await stack.app.inject({
        method: 'POST',
        url: `/api/v1/eval/suites/${suite.json().id}/import`,
        headers: {
          ...people.admin.headers,
          'content-type': 'text/csv',
          'if-match': `"${suite.json().version}"`,
        },
        payload: csv,
      });
      expect(imported.statusCode).toBe(201);
      expect(imported.json().case_count).toBe(cases);
    }
  });
});
