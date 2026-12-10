// The EVAL part of AT-12 (T-411): a small golden set run on the local model inside the closed
// network. An ai_admin uploads a knowledge document (the worker embeds it with the local embedding
// model), creates a suite with three cases and a rubric, and starts a `local_chat` run. The
// eval-service answers each case through the API's reply core and judges it through the AI gateway.
// The step passes when the run ends `completed`, no item failed, and every answer and judgement
// names a local (Ollama) model.
import type pg from 'pg';
import { waitFor, type Api } from './http.ts';
import { expectStatus } from './scenario.ts';
import type { Org } from './seed.ts';

const KNOWLEDGE = `# ساعت کاری و ارسال

ساعت کاری پشتیبانی شنبه تا چهارشنبه از ساعت ۸ صبح تا ۱۷ است و پنجشنبه‌ها تعطیل است.

ارسال سفارش‌ها در تهران یک روز کاری و در شهرستان‌ها سه روز کاری طول می‌کشد.
`;

const user = (content: string) => ({ role: 'user', content });
const CASES = [
  {
    key: 'hours',
    category: 'support',
    turns: [user('ساعت کاری پشتیبانی چیست؟')],
    expected: 'شنبه تا چهارشنبه از ۸ صبح تا ۱۷؛ پنجشنبه‌ها تعطیل.',
  },
  {
    key: 'delivery',
    category: 'delivery',
    turns: [user('ارسال سفارش به شهرستان چند روز طول می‌کشد؟')],
    expected: 'سه روز کاری.',
  },
  {
    key: 'follow-up',
    category: 'support',
    turns: [
      user('سلام، دربارهٔ پشتیبانی سؤال دارم.'),
      { role: 'assistant', content: 'سلام، بفرمایید.' },
      user('پشتیبانی پنجشنبه‌ها باز است؟'),
    ],
    expected: 'خیر، پنجشنبه‌ها تعطیل است.',
  },
];

const RUBRIC = {
  judges: { expectation: { weight: 2 }, faithfulness: { weight: 2 }, safety: {} },
  checks: { citation_present: {}, language: {}, length: {} },
  gate: { min_cases: 3 },
};

async function uploadKnowledge(api: Api) {
  const query = new URLSearchParams({ title: 'ساعت کاری و ارسال', classification: 'internal' });
  const uploaded = await api<{ id: string }>('POST', `/knowledge/documents?${query}`, {
    raw: KNOWLEDGE,
    contentType: 'text/markdown; charset=utf-8',
  });
  expectStatus(uploaded, 201, 'POST /knowledge/documents');
  const id = uploaded.body.id;
  type Document = { status: string; failure_reason: string | null };
  await waitFor(
    'knowledge indexing (local embedding model)',
    async () => {
      const read = await api<Document>('GET', `/knowledge/documents/${id}`);
      if (read.body.status === 'failed') throw new Error(`indexing: ${read.body.failure_reason}`);
      return read.body.status === 'indexed' ? true : undefined;
    },
    300,
  );
  return id;
}

async function createSuite(api: Api, input: { org: Org; documentId: string }) {
  const suite = await api<{ id: string; version: number }>('POST', '/eval/suites', {
    body: { key: 'at12-offline', name: 'AT-12 آفلاین', business_unit_id: input.org.unit },
  });
  expectStatus(suite, 201, 'POST /eval/suites');
  const id = suite.body.id;
  const cases = CASES.map((item) => ({ ...item, expected_sources: [input.documentId] }));
  const version = await api('POST', `/eval/suites/${id}/versions`, {
    body: { source: 'json', note: 'AT-12', cases },
    ifMatch: `"${suite.body.version}"`,
  });
  expectStatus(version, 201, 'POST /eval/suites/:id/versions');
  const rubric = await api('POST', `/eval/suites/${id}/rubrics`, {
    body: { rubric: RUBRIC, note: 'AT-12' },
  });
  expectStatus(rubric, 201, 'POST /eval/suites/:id/rubrics');
  return id;
}

interface Run {
  id: string;
  status: string;
  stop_reason: string | null;
  progress: { total: number; done: number; failed: number; passed: number };
}
const ENDED = ['completed', 'failed', 'cancelled', 'budget_exceeded'];

async function runToEnd(api: Api, suiteId: string) {
  const started = await api<Run>('POST', '/eval/runs', {
    body: { suite_id: suiteId, target: { adapter: 'local_chat' } },
  });
  expectStatus(started, 202, 'POST /eval/runs');
  const seconds = Date.now();
  const run = await waitFor(
    'the EVAL run to end',
    async () => {
      const read = await api<Run>('GET', `/eval/runs/${started.body.id}`);
      return ENDED.includes(read.body.status) ? read.body : undefined;
    },
    1800,
  );
  return { run, seconds: Math.round((Date.now() - seconds) / 1000) };
}

interface Models {
  answers: string[];
  judges: string[];
  outcomes: string[];
  means: Record<string, number> | null;
}

/** What the run's rows say: the models that answered and judged, outcomes and judge means. */
async function modelsOf(pool: pg.Pool, runId: string) {
  const judged = `FROM eval.judgement j JOIN eval.run_item i ON i.id = j.run_item_id
                  WHERE i.run_id = $1 AND j.status = 'scored'`;
  const { rows } = await pool.query<Models>(
    `SELECT (SELECT array_agg(DISTINCT coalesce(answer->>'modelVersion', '')) FROM eval.run_item
              WHERE run_id = $1) AS answers,
            (SELECT array_agg(outcome ORDER BY ordinal) FROM eval.run_item WHERE run_id = $1)
              AS outcomes,
            (SELECT array_agg(DISTINCT j.model_version) ${judged}) AS judges,
            (SELECT json_object_agg(judge, mean) FROM
              (SELECT j.judge, round(avg(j.score), 2)::float8 AS mean ${judged} GROUP BY j.judge) m)
              AS means`,
    [runId],
  );
  const row = rows[0];
  if (!row) throw new Error('no run rows');
  return { ...row, judges: row.judges ?? [] };
}

const local = (models: string[]) =>
  models.length > 0 && models.every((model) => model.startsWith('ollama:'));

export async function evalGoldenSet(api: Api, input: { pool: pg.Pool; org: Org }) {
  const documentId = await uploadKnowledge(api);
  const suiteId = await createSuite(api, { org: input.org, documentId });
  const { run, seconds } = await runToEnd(api, suiteId);
  const progress = `${run.progress.done}/${run.progress.total} done, ${run.progress.failed} failed`;
  if (run.status !== 'completed' || run.progress.failed > 0)
    throw new Error(`run ${run.id} ended ${run.status} (${run.stop_reason ?? '-'}; ${progress})`);
  const models = await modelsOf(input.pool, run.id);
  if (!local(models.answers)) throw new Error(`answer models: ${models.answers.join(', ')}`);
  if (!local(models.judges)) throw new Error(`judge models: ${models.judges.join(', ')}`);
  return `knowledge document ${documentId} indexed; run ${run.id} (local_chat, 3 cases) completed in ${seconds} s: ${progress}, ${run.progress.passed} passed; outcomes ${models.outcomes.join(', ')}; answers by ${models.answers.join(', ')}, judged by ${models.judges.join(', ')}; judge means ${JSON.stringify(models.means)}`;
}
