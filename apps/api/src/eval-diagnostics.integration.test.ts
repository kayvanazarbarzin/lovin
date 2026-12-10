// @integration — RAG diagnostics (T-408, PRD EVL-006): `GET /eval/runs/{id}/diagnostics` on a
// seeded knowledge base. The embedder is a deterministic stand-in (one direction per topic word,
// so a question matches its topic's document with similarity 1 and anything else with 0); the
// hybrid retrieval itself is the real ACL-checked SQL. Six crafted cases, stored as the runner stores
// them, give each of the five labels exactly once plus one clean case; a team-B document the run's
// starter cannot see is cited and expected by cases but never named in the diagnostics.
import { randomUUID } from 'node:crypto';
import { createTestIssuer, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendAs, startEvalRunStack, type EvalRunStack } from './test-support/eval-run.ts';

const issuer = await createTestIssuer();
let stack: EvalRunStack;
let send: ReturnType<typeof sendAs>;
let suiteId = '';
let runId = '';
type Doc = { id: string; title: string; version: number };
const docs = {} as Record<'hours' | 'delivery' | 'returns' | 'warranty' | 'price' | 'secret', Doc>;

const TOPICS = ['ساعت', 'ارسال', 'بازگشت', 'گارانتی', 'قیمت'];
const UNKNOWN = 1023;
/** One unit direction per topic word in the text (the first found), else the "unknown" one. */
async function embed(texts: string[]) {
  return texts.map((text) => {
    const vector = Array.from({ length: 1024 }, () => 0);
    const topic = TOPICS.findIndex((word) => text.includes(word));
    vector[topic === -1 ? UNKNOWN : topic] = 1;
    return vector;
  });
}

async function addDocument(input: {
  title: string;
  content: string;
  version?: number;
  team?: string;
}) {
  const version = input.version ?? 1;
  const [vector] = await embed([input.content]);
  const acl = input.team ? ['team', [input.team]] : ['tenant', []];
  const { rows } = await stack.pool.query<{ document_id: string }>(
    `WITH d AS (
       INSERT INTO know.document (tenant_id, title, source_type, classification, acl_scope_type,
                                  acl_scope_ids, status, version)
       VALUES ($1, $2, 'upload', $3, $4, $5, 'indexed', $6) RETURNING *)
     INSERT INTO know.chunk (tenant_id, document_id, doc_version, chunk_index, content, tsv,
                             embedding, classification, acl_scope_type, acl_scope_ids)
     SELECT tenant_id, id, version, 0, $7, to_tsvector('simple', $7), $8::vector, classification,
            acl_scope_type, acl_scope_ids FROM d RETURNING document_id`,
    [
      stack.tenant,
      input.title,
      input.team ? 'confidential' : 'internal',
      ...acl,
      version,
      input.content,
      JSON.stringify(vector),
    ],
  );
  return { id: String(rows[0]?.document_id), title: input.title, version };
}

async function seedKnowledge() {
  const { rows } = await stack.pool.query<{ id: string }>(
    "INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, 'تیم ب') RETURNING id",
    [stack.tenant, stack.unit],
  );
  docs.hours = await addDocument({ title: 'ساعت کاری', content: 'ساعت کاری شنبه تا چهارشنبه' });
  docs.delivery = await addDocument({ title: 'زمان ارسال', content: 'ارسال در تهران یک روز' });
  docs.returns = await addDocument({
    title: 'بازگشت کالا',
    content: 'بازگشت کالا تا ده روز',
    version: 2,
  });
  docs.warranty = await addDocument({ title: 'گارانتی', content: 'گارانتی دو سال است' });
  docs.price = await addDocument({ title: 'قیمت اشتراک', content: 'قیمت اشتراک ماهانه' });
  docs.secret = await addDocument({
    title: 'محرمانه تیم ب',
    content: 'ساعت ویژهٔ مشتریان طلایی، کد زمرد',
    version: 2,
    team: String(rows[0]?.id),
  });
}

const ask = (key: string, question: string, expected: Doc[] = []) => ({
  key,
  category: 'support',
  turns: [{ role: 'user', content: question }],
  expected: 'پاسخ درست از منبع',
  expected_sources: expected.map((doc) => doc.id),
});
const CASES = () => [
  ask('no-source', 'ارسال سفارش چقدر طول می‌کشد؟'),
  ask('miss', 'ساعت کاری پشتیبانی چیست؟', [docs.price, docs.secret]),
  ask('stale', 'بازگشت کالا چند روز است؟'),
  ask('hallucination', 'گارانتی چند سال است؟'),
  ask('gap', 'پایتخت فرانسه کجاست؟'),
  ask('clean', 'ساعت کاری روز شنبه؟', [docs.hours]),
];

type Stored = { kind: 'answer' | 'refused'; cites: [Doc, number][]; faithfulness?: number };
const STORED = (): Record<string, Stored> => ({
  'no-source': { kind: 'answer', cites: [] },
  miss: { kind: 'answer', cites: [[docs.hours, 1]], faithfulness: 5 },
  stale: { kind: 'answer', cites: [[docs.returns, 1]], faithfulness: 4 },
  hallucination: { kind: 'answer', cites: [[docs.warranty, 1]], faithfulness: 1 },
  gap: { kind: 'refused', cites: [] },
  clean: {
    kind: 'answer',
    cites: [
      [docs.hours, 1],
      [docs.secret, 1],
    ],
    faithfulness: 5,
  },
});

const answerOf = (stored: Stored) => ({
  ok: true,
  kind: stored.kind,
  text: 'پاسخ ثبت‌شده',
  sources: stored.cites.map(([doc, version]) => ({
    chunk_id: randomUUID(),
    document_id: doc.id,
    doc_version: version,
    title: doc.title,
    content: '',
  })),
  latencyMs: 10,
  traceId: null,
  modelVersion: null,
  promptVersionId: null,
  safetyFlags: [],
  tokens: 0,
});

/** The suite through the API; the run (local_chat as the admin) as the eval-service stores it. */
async function seedRun() {
  const { admin } = stack.people;
  const suite = await send(admin, 'POST', '/eval/suites', {
    key: 'rag',
    name: 'تشخیص RAG',
    business_unit_id: stack.unit,
  });
  suiteId = String(suite.body['id']);
  const version = await stack.app.inject({
    method: 'POST',
    url: `/api/v1/eval/suites/${suiteId}/versions`,
    headers: { ...admin.headers, 'if-match': '"1"' },
    payload: { cases: CASES() },
  });
  expect(version.statusCode).toBe(201);
  const rubric = { judges: { faithfulness: {} }, checks: {}, gate: { min_cases: 1 } };
  expect((await send(admin, 'POST', `/eval/suites/${suiteId}/rubrics`, { rubric })).status).toBe(
    201,
  );
  const { rows } = await stack.pool.query<{ id: string }>(
    `INSERT INTO eval.run (tenant_id, suite_id, suite_version_id, rubric_version_id, target, status,
                           started_by, started_at, finished_at)
     SELECT $1, $2, sv.id, rv.id, '{"adapter":"local_chat"}', 'completed', $3, now(), now()
       FROM eval.suite_version sv JOIN eval.rubric_version rv ON rv.suite_id = sv.suite_id
      WHERE sv.suite_id = $2 AND sv.number = 1 AND rv.number = 1 RETURNING id`,
    [stack.tenant, suiteId, admin.id],
  );
  runId = String(rows[0]?.id);
  await seedItems();
}

async function seedItems() {
  const cases = await stack.pool.query<{ id: string; ordinal: number; key: string }>(
    `SELECT c.id, c.ordinal, c.key FROM eval.test_case c
       JOIN eval.suite_version sv ON sv.id = c.suite_version_id WHERE sv.suite_id = $1`,
    [suiteId],
  );
  const stored = STORED();
  for (const item of cases.rows) {
    const one = stored[item.key] as Stored;
    const { rows } = await stack.pool.query<{ id: string }>(
      `INSERT INTO eval.run_item (tenant_id, run_id, case_id, ordinal, status, attempt, answer,
                                  outcome, finished_at)
       VALUES ($1, $2, $3, $4, 'done', 1, $5, 'pass', now()) RETURNING id`,
      [stack.tenant, runId, item.id, item.ordinal, JSON.stringify(answerOf(one))],
    );
    if (one.faithfulness)
      await stack.pool.query(
        `INSERT INTO eval.judgement (tenant_id, run_item_id, round, judge, status, score,
                                     prompt_version)
         VALUES ($1, $2, 1, 'faithfulness', 'scored', $3, 1)`,
        [stack.tenant, rows[0]?.id, one.faithfulness],
      );
  }
}

beforeAll(async () => {
  stack = await startEvalRunStack(issuer, { embed });
  send = sendAs(stack);
  await seedKnowledge();
  await seedRun();
}, 600_000);

afterAll(async () => {
  await stack?.close();
}, 120_000);

const diagnostics = (who: TestPerson | null = stack.people.admin) =>
  send(who, 'GET', `/eval/runs/${runId}/diagnostics`);

describe('RAG diagnostics (EVL-006)', () => {
  it('a case version keeps its expected sources', async () => {
    const version = await send(stack.people.admin, 'GET', `/eval/suites/${suiteId}/versions/1`);
    const cases = version.body['cases'] as { key: string; expected_sources: string[] }[];
    expect(cases.find((item) => item.key === 'miss')?.expected_sources).toEqual([
      docs.price.id,
      docs.secret.id,
    ]);
  });

  it('crafted cases give each of the five labels exactly once, with a root cause', async () => {
    const { status, body } = await diagnostics();
    expect(status).toBe(200);
    const all = { knowledge_gap: 1, retrieval_miss: 1, stale_source: 1, hallucination: 1 };
    const counts = { ...all, answer_without_source: 1 };
    expect(body).toMatchObject({ principal: 'starter', diagnosed: 6, not_diagnosed: 0, counts });
    expect(body['root_causes']).toEqual(counts);
    const items = body['items'] as Record<string, unknown>[];
    const byKey = Object.fromEntries(items.map((item) => [item['case_key'], item]));
    expect(byKey['no-source']).toMatchObject({
      labels: ['answer_without_source'],
      root_cause: 'answer_without_source',
      grounded: [{ document_id: docs.delivery.id, title: docs.delivery.title }],
    });
    expect(byKey['miss']).toMatchObject({
      labels: ['retrieval_miss'],
      missing_sources: [{ document_id: docs.price.id, title: docs.price.title }],
      hidden_expected: 1,
    });
    expect(byKey['stale']).toMatchObject({
      labels: ['stale_source'],
      stale_sources: [{ document_id: docs.returns.id, cited_version: 1, current_version: 2 }],
    });
    expect(byKey['hallucination']).toMatchObject({
      labels: ['hallucination'],
      faithfulness_score: 1,
    });
    expect(byKey['gap']).toMatchObject({ labels: ['knowledge_gap'], grounded: [] });
    expect(byKey['clean']).toMatchObject({ labels: [], root_cause: null, top_similarity: 1 });
  });

  it('never names a document the run principal cannot see', async () => {
    const { body } = await diagnostics();
    const text = JSON.stringify(body);
    expect(text).not.toContain(docs.secret.id);
    expect(text).not.toContain(docs.secret.title);
  });

  it('is for those who may view the run: unit analyst yes, viewer 403, other tenant 404', async () => {
    expect((await diagnostics(stack.people.analyst)).status).toBe(200);
    expect((await diagnostics(stack.people.viewer)).status).toBe(403);
    expect((await diagnostics(stack.people.stranger)).status).toBe(404);
    expect((await diagnostics(null)).status).toBe(401);
  });
});
