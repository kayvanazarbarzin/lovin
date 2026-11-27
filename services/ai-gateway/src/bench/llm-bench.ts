// Persian LLM benchmark (T-024). From services/ai-gateway:
//   BENCH_MODELS=qwen3:8b,qwen2.5:7b BENCH_LABEL=gpu node src/bench/llm-bench.ts
// Env: OLLAMA_URL (default http://127.0.0.1:11434), BENCH_EMBED_MODEL (e.g. bge-m3),
// BENCH_LIMIT (questions, default 50), BENCH_NUM_GPU (0 forces CPU), BENCH_OUT (JSON path).
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ollamaProvider, type OllamaProvider } from '../ollama.ts';
import { correct, percentile, persianRatio, recallAt, type Question } from './score.ts';

const SYSTEM =
  'تو دستیار پشتیبانی شرکت هستی. فقط بر اساس «متن» پاسخ بده، کوتاه و به زبان فارسی. ' +
  'اگر پاسخ در متن نیست دقیقاً بنویس: «در متن نیامده است».';

const env = process.env;
const ollama = ollamaProvider({ baseUrl: env['OLLAMA_URL'] ?? 'http://127.0.0.1:11434' });
const limit = Number(env['BENCH_LIMIT'] ?? 50);
const numGpu = env['BENCH_NUM_GPU'];
const options = {
  temperature: 0,
  seed: 7,
  num_predict: 128,
  num_ctx: 2048,
  ...(numGpu ? { num_gpu: Number(numGpu) } : {}),
};

interface Row {
  id: number;
  kind: Question['kind'];
  ok: boolean;
  fa: number;
  text: string;
  ttftMs: number;
  totalMs: number;
  tokensPerSecond: number;
}

async function askAll(
  provider: OllamaProvider,
  model: string,
  questions: Question[],
): Promise<Row[]> {
  await provider.pull(model);
  const ask = (q: Question) =>
    provider.chat({
      model,
      options,
      messages: [
        { role: 'system', content: SYSTEM },
        {
          role: 'user',
          content: `متن: ${q.context}
پرسش: ${q.question}`,
        },
      ],
    });
  await ask(questions[0] as Question); // loads the model; not measured
  const rows: Row[] = [];
  for (const question of questions) {
    const result = await ask(question);
    const ok = correct(question, result.text);
    rows.push({
      id: question.id,
      kind: question.kind,
      ok,
      fa: persianRatio(result.text),
      ...result,
    });
  }
  return rows;
}

function summarize(model: string, rows: Row[]) {
  const share = (kind: string) => {
    const subset = rows.filter((row) => row.kind === kind);
    return subset.length ? subset.filter((row) => row.ok).length / subset.length : null;
  };
  const p = (key: 'ttftMs' | 'totalMs', q: number) =>
    Math.round(
      percentile(
        rows.map((row) => row[key]),
        q,
      ),
    );
  return {
    model,
    accuracy: rows.filter((row) => row.ok).length / rows.length,
    fact: share('fact'),
    unknown: share('unknown'),
    reasoning: share('reasoning'),
    persianRatio: rows.reduce((sum, row) => sum + row.fa, 0) / rows.length,
    ttftP50: p('ttftMs', 0.5),
    ttftP95: p('ttftMs', 0.95),
    totalP50: p('totalMs', 0.5),
    totalP95: p('totalMs', 0.95),
    tokensPerSecond: Math.round(
      rows.reduce((sum, row) => sum + row.tokensPerSecond, 0) / rows.length,
    ),
    samples: rows.map(({ id, ok, text }) => ({ id, ok, text })),
  };
}

async function runEmbeddings(model: string, questions: Question[]) {
  await ollama.pull(model);
  const contexts = [...new Set(questions.map((q) => q.context))];
  const started = performance.now();
  const contextVectors = await ollama.embed(model, contexts);
  const questionVectors = await ollama.embed(
    model,
    questions.map((q) => q.question),
  );
  const perTextMs = (performance.now() - started) / (contexts.length + questions.length);
  const truth = questions.map((q) => contexts.indexOf(q.context));
  return {
    model,
    dimensions: contextVectors[0]?.length,
    contexts: contexts.length,
    recallAt1: recallAt(1, questionVectors, contextVectors, truth),
    recallAt3: recallAt(3, questionVectors, contextVectors, truth),
    msPerText: Math.round(perTextMs),
  };
}

const dataset = resolve(import.meta.dirname, '../../bench/fa-questions.json');
const questions = (JSON.parse(await readFile(dataset, 'utf8')) as Question[]).slice(0, limit);
const results = {
  label: env['BENCH_LABEL'] ?? 'default',
  at: new Date().toISOString(),
  options,
  models: [] as unknown[],
  embeddings: null as unknown,
};
for (const model of (env['BENCH_MODELS'] ?? '').split(',').filter(Boolean)) {
  const result = summarize(model, await askAll(ollama, model, questions));
  const { samples: _samples, ...summary } = result;
  console.log(JSON.stringify(summary));
  results.models.push(result);
}
if (env['BENCH_EMBED_MODEL']) {
  results.embeddings = await runEmbeddings(env['BENCH_EMBED_MODEL'], questions);
  console.log(JSON.stringify(results.embeddings));
}
if (env['BENCH_OUT']) await writeFile(env['BENCH_OUT'], JSON.stringify(results, null, 2) + '\n');
