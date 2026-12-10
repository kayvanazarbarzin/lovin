// A run's RAG diagnostics (T-408, PRD EVL-006), computed when asked: each answered item of the
// run's latest rounds is labelled (diagnostics.ts) against a retrieval of its question as the run's
// principal — the starter for `local_chat` and `fixture`, the channel responder for
// `channel_stub` — through the ACL-checked `retrieve` with the chat core's k and threshold. So the
// diagnostics show today's knowledge base as that principal sees it; cited and expected documents
// are named only when that principal may see them. Questions are embedded in batches first.
import { loadAccess, type Access } from '@lavin/authz';
import { rubricSchema } from '@lavin/eval-service';
import { normalizePersian } from '@lavin/i18n';
import type { Pool } from 'pg';
import { MIN_SIMILARITY, responderAccess, SOURCES_K } from '../ai/index.ts';
import { retrieve, visibleChunks, type Embed } from '../knowledge/index.ts';
import {
  diagnoseItem,
  LABELS,
  type ItemDiagnosis,
  type Label,
  type VisibleDocument,
} from './diagnostics.ts';
import { findRun, VIEW_RUN } from './runs.ts';

const BATCH = 32;

interface ItemRow {
  id: string;
  ordinal: number;
  key: string;
  turns: { role: string; content: string }[];
  expected_sources: string[];
  answer: {
    ok: boolean;
    kind?: 'answer' | 'refused' | 'handoff';
    sources?: { document_id: string; doc_version: number }[];
  } | null;
  faithfulness: number | null;
}

const ITEMS = `SELECT i.id, i.ordinal, c.key, c.turns, c.expected_sources, i.answer,
    (SELECT j.score FROM eval.judgement j
      WHERE j.run_item_id = i.id AND j.round = i.round AND j.judge = 'faithfulness'
        AND j.status = 'scored') AS faithfulness
   FROM eval.run_item i JOIN eval.test_case c ON c.id = i.case_id
  WHERE i.run_id = $1 ORDER BY i.ordinal`;

/** Whose retrieval the run used, and the Faithfulness pass mark of its rubric. */
async function setupOf(pool: Pool, input: { runId: string; tenantId: string }) {
  const { rows } = await pool.query<{ adapter: string; keycloak_sub: string; rubric: unknown }>(
    `SELECT r.target->>'adapter' AS adapter, p.keycloak_sub, rv.rubric
       FROM eval.run r JOIN orgs.user_profile p ON p.id = r.started_by
       JOIN eval.rubric_version rv ON rv.id = r.rubric_version_id
      WHERE r.id = $1 AND r.tenant_id = $2`,
    [input.runId, input.tenantId],
  );
  const row = rows[0];
  if (!row) throw new Error(`run ${input.runId} has no starter`);
  const responder = row.adapter === 'channel_stub';
  const principal = responder
    ? responderAccess(input.tenantId)
    : await loadAccess(pool, {
        kind: 'user',
        subject: row.keycloak_sub,
        groups: [],
        tenantId: input.tenantId,
      });
  const rubric = rubricSchema.safeParse(row.rubric);
  const passAt = rubric.success ? (rubric.data.judges.faithfulness?.pass_at ?? null) : null;
  return { principal, kind: responder ? ('responder' as const) : ('starter' as const), passAt };
}

/** An embedder that answers the questions from one batched pass (else asks the real one). */
async function cachedEmbed(embed: Embed, texts: string[]): Promise<Embed> {
  const vectors = new Map<string, number[]>();
  const distinct = [...new Set(texts)];
  for (let start = 0; start < distinct.length; start += BATCH) {
    const batch = distinct.slice(start, start + BATCH);
    const embedded = await embed(batch);
    batch.forEach((text, index) => vectors.set(text, embedded[index] ?? []));
  }
  return async (asked) =>
    asked.every((text) => vectors.has(text))
      ? asked.map((text) => vectors.get(text) ?? [])
      : embed(asked);
}

async function visibleDocuments(pool: Pool, access: Access, ids: string[]) {
  const visible = new Map<string, VisibleDocument>();
  if (ids.length === 0) return visible;
  const acl = visibleChunks(access, 2);
  const { rows } = await pool.query<{ id: string; title: string; version: number }>(
    `SELECT c.id, c.title, c.version FROM know.document c
      WHERE c.id = ANY($1::uuid[]) AND c.status <> 'archived' AND ${acl.text}`,
    [[...new Set(ids)], ...acl.values],
  );
  for (const row of rows) visible.set(row.id, { title: row.title, version: row.version });
  return visible;
}

const questionOf = (row: ItemRow) =>
  normalizePersian(row.turns.findLast((turn) => turn.role === 'user')?.content ?? '').trim();

function summary(items: ItemDiagnosis[]) {
  const zero = () => Object.fromEntries(LABELS.map((label) => [label, 0])) as Record<Label, number>;
  const counts = zero();
  const causes = zero();
  for (const item of items) {
    for (const label of item.labels) counts[label] += 1;
    if (item.root_cause) causes[item.root_cause] += 1;
  }
  return { counts, root_causes: causes };
}

type Setup = Awaited<ReturnType<typeof setupOf>>;

async function diagnoseRows(deps: { pool: Pool; embed: Embed }, setup: Setup, rows: ItemRow[]) {
  const questions = rows.map(questionOf);
  const embed = await cachedEmbed(deps.embed, questions.filter(Boolean));
  const ids = rows.flatMap((row) => [
    ...row.expected_sources,
    ...(row.answer?.sources ?? []).map((source) => source.document_id),
  ]);
  const visible = await visibleDocuments(deps.pool, setup.principal, ids);
  const items = [];
  for (const [index, row] of rows.entries()) {
    const question = questions[index] ?? '';
    const retrieved = await retrieve({ pool: deps.pool, embed }, setup.principal, question, {
      k: SOURCES_K,
    });
    const score = row.faithfulness;
    const diagnosis = diagnoseItem({
      answerKind: row.answer?.kind ?? 'answer',
      cited: row.answer?.sources ?? [],
      expected: row.expected_sources,
      retrieved,
      visible,
      faithfulness:
        score !== null && setup.passAt !== null ? { score, passAt: setup.passAt } : null,
      minSimilarity: MIN_SIMILARITY,
    });
    items.push({ item_id: row.id, ordinal: row.ordinal, case_key: row.key, ...diagnosis });
  }
  return items;
}

/** The diagnostics of a run the caller may view; undefined when it is not in their scope. */
export async function runDiagnostics(
  deps: { pool: Pool; embed: Embed },
  access: Access,
  runId: string,
) {
  const run = await findRun(deps.pool, access, { id: runId, permission: VIEW_RUN });
  if (!run) return undefined;
  const setup = await setupOf(deps.pool, { runId: run.id, tenantId: access.tenantId });
  const { rows } = await deps.pool.query<ItemRow>(ITEMS, [run.id]);
  const answered = rows.filter((row) => row.answer?.ok === true);
  const items = await diagnoseRows(deps, setup, answered);
  return {
    run_id: run.id,
    principal: setup.kind,
    computed_at: new Date(),
    diagnosed: items.length,
    not_diagnosed: rows.length - items.length,
    ...summary(items),
    items,
  };
}
