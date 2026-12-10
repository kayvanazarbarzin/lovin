// @integration — T-318 AI ideas and copy variants (PRD CNT-004/005, §7.2, E12 AC fact guard) on the
// real AI gateway and the real local model (Ollama qwen2.5:7b + bge-m3): a variant of a draft is
// stored as a new version with its provenance (prompt key/version, model version, trace with the
// retrieval, the Brand Core version and the sources it cites) and enters review only after a
// person accepts it; ideas from a brief land in the inbox marked `ai`. With a stubbed model
// output the guard removes the unsourced claim and the forbidden word and says so (flags in the
// version, the response and the trace); a variant the guard empties stores nothing and is
// reported. A role without content.draft.create gets 403.
import { loadAccess } from '@lavin/authz';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  type TestPerson,
} from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { contentRoutes } from './modules/content/index.ts';
import { gatewayEmbedder } from './modules/knowledge/index.ts';
import {
  activatePrompt,
  addDocument,
  startAssistStack,
  type AssistStack,
} from './test-support/assist.ts';
import { startStubGateway } from './test-support/stub-gateway.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
let stack: AssistStack;
let stub: { app: Awaited<ReturnType<typeof buildApp>>; replies: string[]; close: () => void };
const people = {} as Record<'creator' | 'approver', TestPerson>;
const ids = { unit: '', brand: '', core: '', brief: '', prompt: '' };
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

const call = (app: AssistStack['app'], who: TestPerson, url: string, payload?: object) =>
  app.inject({
    method: payload ? 'POST' : 'GET',
    url: `/api/v1${url}`,
    headers: who.headers,
    ...(payload ? { payload } : {}),
  });
/** POST without a body, with `If-Match`. */
const callIf = (app: AssistStack['app'], who: TestPerson, url: string, ifMatch: string) =>
  app.inject({
    method: 'POST',
    url: `/api/v1${url}`,
    headers: { ...who.headers, 'if-match': ifMatch },
  });

async function seedContent() {
  const one = async (sql: string, values: unknown[]) =>
    String((await stack.pool.query<{ id: string }>(sql, values)).rows[0]?.id);
  ids.unit = await one('SELECT id FROM orgs.business_unit WHERE tenant_id = $1', [stack.tenant]);
  const person = (role: string) =>
    createPerson(stack.pool, issuer, {
      tenantId: stack.tenant,
      role,
      businessUnitId: ids.unit,
      scope: { type: 'business_unit', id: ids.unit },
    });
  people.creator = await person('content_creator');
  people.approver = await person('brand_approver');
  ids.brand = await one(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'لاوین') RETURNING id",
    [stack.tenant, ids.unit],
  );
  ids.core = await one(
    `INSERT INTO cntn.brand_core_version (tenant_id, business_unit_id, brand_id, number, sections,
       status, created_by, approved_by, approved_at)
     VALUES ($1, $2, $3, 1, $4, 'approved', $5, $6, now()) RETURNING id`,
    [stack.tenant, ids.unit, ids.brand, SECTIONS, people.creator.id, people.approver.id],
  );
  ids.brief = await one(
    `INSERT INTO cntn.brief (tenant_id, business_unit_id, brand_id, title, goal, audience, channel,
       format, owner_id)
     VALUES ($1, $2, $3, 'معرفی لاوین در بله', 'آشنایی تیم‌های فروش با لاوین', 'مدیران فروش',
       'bale', 'caption', $4) RETURNING id`,
    [stack.tenant, ids.unit, ids.brand, people.creator.id],
  );
}

async function startStub() {
  const stand = await startStubGateway(stack.pool, stack.tenant);
  const audit = createAuditStore(stack.pool);
  const app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(stack.pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [
      contentRoutes({ pool: stack.pool, audit, gateway: stand.gateway, embed: stack.embed }),
    ],
  });
  return { app, replies: stand.replies, close: stand.close };
}

async function newDraft(app: AssistStack['app'], title: string) {
  const blocks = [
    {
      type: 'paragraph',
      dir: 'rtl',
      text: 'لاوین به تیم‌های فروش کمک می‌کند مشتریان را پیگیری کنند.',
    },
  ];
  const created = await call(app, people.creator, '/drafts', {
    brand_id: ids.brand,
    format: 'caption',
    title,
    blocks,
  });
  expect(created.statusCode).toBe(201);
  return String(created.json()['id']);
}

beforeAll(async () => {
  stack = await startAssistStack(issuer, ({ pool, audit, gateway }) => [
    contentRoutes({ pool, audit, gateway, embed: gatewayEmbedder(gateway) }),
  ]);
  await seedContent();
  await addDocument(stack, {
    title: 'مشتریان لاوین',
    content: 'در سال ۱۴۰۲ بیش از ۳۰۰ شرکت ایرانی از لاوین برای مدیریت فروش استفاده کردند.',
    classification: 'internal',
    acl: { type: 'tenant', ids: [] },
  });
  ids.prompt = await activatePrompt(
    stack,
    'content.variants',
    'تو نویسنده‌ی محتوای برند هستی. یک کپشن کوتاه فارسی (حداکثر سه جمله) بنویس. در جمله‌ی اول بگو لاوین چیست و شماره‌ی منبع را مثل [1] بیاور. فقط متن کپشن را بنویس.',
  );
  await activatePrompt(
    stack,
    'content.ideas',
    'برای بریف داده‌شده ایده‌های کوتاه محتوا به فارسی بنویس؛ هر ایده در یک خط، بدون شماره، بدون آمار.',
  );
  stub = await startStub();
}, 900_000);

afterAll(async () => {
  stub?.close();
  await stub?.app.close();
  await stack?.stop();
}, 120_000);

// The 7B model on a CI runner's CPU takes more than the default minute per generation.
describe('T-318 variants on the real local model', () => {
  it('stores a variant version with its provenance; review waits for a person to accept it', async () => {
    const id = await newDraft(stack.app, 'معرفی لاوین');
    const reply = await call(stack.app, people.creator, `/drafts/${id}/variants`, { count: 1 });
    expect(reply.statusCode).toBe(201);
    const body = reply.json();
    expect(body.versions).toHaveLength(1);
    const ai = body.versions[0].ai;
    expect(ai).toMatchObject({
      prompt_key: 'content.variants',
      prompt_version: 1,
      brand_core_version_id: ids.core,
      brand_core_version: 1,
    });
    expect(ai.model_version).not.toBe('');
    expect(ai.sources.length).toBeGreaterThan(0);
    for (const source of ai.sources) expect(['brand_core', 'knowledge']).toContain(source.kind);
    const trace = await stack.pool.query(
      'SELECT prompt_version_id, retrieval_ids, safety_flags FROM aiml.response_trace WHERE id = $1',
      [ai.trace_id],
    );
    expect(trace.rows[0].prompt_version_id).toBe(ids.prompt);
    expect(trace.rows[0].retrieval_ids.length).toBeGreaterThan(0);
    expect(trace.rows[0].safety_flags).toEqual(expect.arrayContaining(ai.flags));
    const versions = (await call(stack.app, people.creator, `/drafts/${id}/versions`)).json()[
      'items'
    ];
    const byNumber = new Map(versions.map((v: { number: number }) => [v.number, v]));
    expect((byNumber.get(1) as { ai: unknown }).ai).toBeNull();
    expect((byNumber.get(2) as { ai: { trace_id: string } }).ai.trace_id).toBe(ai.trace_id);
    const stored = await stack.pool.query(
      'SELECT body FROM cntn.draft_version WHERE draft_id = $1 AND number = 2',
      [id],
    );
    expect(JSON.stringify(stored.rows[0].body)).not.toContain('ارزان');

    const draft = (await call(stack.app, people.creator, `/drafts/${id}`)).json();
    const submit = await callIf(
      stack.app,
      people.creator,
      `/drafts/${id}/submit`,
      `"${draft.version}"`,
    );
    expect(submit.statusCode).toBe(409);
    expect(submit.json().code).toBe('AI_VERSION_NOT_ACCEPTED');
    const accepted = await callIf(
      stack.app,
      people.creator,
      `/drafts/${id}/versions/2/rollback`,
      `"${draft.version}"`,
    );
    expect(accepted.statusCode).toBe(201);
    const after = (await call(stack.app, people.creator, `/drafts/${id}`)).json();
    expect(after.current_version).toBe(3);
    const resubmit = await callIf(
      stack.app,
      people.creator,
      `/drafts/${id}/submit`,
      `"${after.version}"`,
    );
    expect(resubmit.statusCode).toBe(202);
    const busy = await call(stack.app, people.creator, `/drafts/${id}/variants`, { count: 1 });
    expect(busy.statusCode).toBe(409);
    expect(busy.json().code).toBe('REVIEW_OPEN');
  }, 300_000);

  it('adds ideas from a brief to the inbox, marked ai', async () => {
    const reply = await call(stack.app, people.creator, `/briefs/${ids.brief}/ideas/generate`, {
      count: 2,
    });
    expect(reply.statusCode).toBe(201);
    const items = reply.json()['items'] as {
      id: string;
      body: string;
      ai: { prompt_key: string };
    }[];
    expect(items.length).toBeGreaterThan(0);
    const rows = await stack.pool.query(
      'SELECT body, source, brief_id, ai FROM cntn.idea WHERE id = ANY($1) ORDER BY created_at',
      [items.map((item) => item.id)],
    );
    for (const row of rows.rows) {
      expect(row).toMatchObject({
        source: 'ai',
        brief_id: ids.brief,
        ai: { prompt_key: 'content.ideas', prompt_version: 1 },
      });
      expect(row.body).not.toContain('ارزان');
    }
  }, 300_000);
});

describe('T-318 fact-claim guard (stubbed model output)', () => {
  it('removes the unsourced claim and the forbidden word, says so, and stores nothing for an emptied variant', async () => {
    const id = await newDraft(stub.app, 'نسخه با گارد');
    stub.replies.push(
      'لاوین فروش شما را ۵۰٪ بیشتر می‌کند. لاوین CRM فارسی و خودمیزبان است [1]. نسخه‌ی ارزان را همین امروز بخرید.',
      'مشتریان ما می‌گویند لاوین بهترین CRM ایران است.',
    );
    const reply = await call(stub.app, people.creator, `/drafts/${id}/variants`, { count: 2 });
    expect(reply.statusCode).toBe(201);
    const body = reply.json();
    expect(body.current_version).toBe(2);
    expect(body.versions).toHaveLength(1);
    const ai = body.versions[0].ai;
    expect(ai.flags).toEqual(['uncited_claim_removed', 'forbidden_word_removed']);
    expect(ai.removed).toEqual({ uncited_claim: 1, forbidden_word: 1 });
    expect(ai.sources).toEqual([
      { kind: 'brand_core', version_id: ids.core, field: 'key_messages', index: 0, n: 1 },
    ]);
    expect(body.skipped).toEqual([
      {
        flags: ['uncited_claim_removed'],
        removed: { uncited_claim: 1, forbidden_word: 0 },
        trace_id: expect.any(String),
      },
    ]);
    const stored = await stack.pool.query(
      'SELECT number, body, ai FROM cntn.draft_version WHERE draft_id = $1 ORDER BY number',
      [id],
    );
    expect(stored.rows).toHaveLength(2);
    expect(stored.rows[1].body.blocks.map((block: { text: string }) => block.text)).toEqual([
      'لاوین CRM فارسی و خودمیزبان است [1].',
    ]);
    const traces = await stack.pool.query(
      'SELECT safety_flags FROM aiml.response_trace WHERE id = ANY($1) ORDER BY created_at',
      [[ai.trace_id, body.skipped[0].trace_id]],
    );
    expect(traces.rows.map((row) => row.safety_flags)).toEqual([
      ['forbidden_word_removed', 'uncited_claim_removed'],
      ['uncited_claim_removed'],
    ]);
  });

  it('a role without content.draft.create gets 403', async () => {
    const id = await newDraft(stub.app, 'بدون مجوز');
    const variants = await call(stub.app, people.approver, `/drafts/${id}/variants`, { count: 1 });
    expect(variants.statusCode).toBe(403);
    const ideas = await call(stub.app, people.approver, `/briefs/${ids.brief}/ideas/generate`, {
      count: 1,
    });
    expect(ideas.statusCode).toBe(403);
  });
});
