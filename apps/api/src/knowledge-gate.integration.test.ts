// @integration — knowledge gate (T-421, ADR-009 §5, EVL-005) on migrated PostgreSQL + pgvector:
// real ingestion (`ingestPendingDocuments`, an in-memory file store and a fixed embedding; the
// embedder has its own tests) and the real gate job (`runKnowledgeGate`) over the eval tables. The
// gate's runs are started by the job; the test finishes them as the eval-service stores them
// (completed run, done items, scored judgements) against an approved baseline (expectation 4).
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import type { ObjectStore } from '@lavin/files';
import { CATALOG, KNOWLEDGE_GATE_KEY, syncDefinitions } from '@lavin/settings';
import { createPerson, createTestIssuer, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runKnowledgeGate } from './knowledge-gate.ts';
import { ingestPendingDocuments, retrieve } from './modules/knowledge/index.ts';
import {
  seedSuite,
  sendAs,
  startEvalRunStack,
  type EvalRunStack,
} from './test-support/eval-run.ts';

const issuer = await createTestIssuer();
const QUESTION = 'رنگ لوگوی شرکت';
const files = new Map<string, string>();
const store = { get: async (key: string) => Buffer.from(files.get(key) ?? '') } as ObjectStore;
const embed = async (texts: string[]) => texts.map(() => [1, ...new Array<number>(1023).fill(0)]);
let stack: EvalRunStack;
let uploader: TestPerson;
let documentId: string;

const deps = () => ({ pool: stack.pool, tenantId: stack.tenant });
const ingest = () => ingestPendingDocuments({ ...deps(), store, embed });
const gateStep = () => runKnowledgeGate(deps());

async function upload(input: { text: string; documentId?: string; by?: TestPerson }) {
  const key = `knowledge/${randomUUID()}.md`;
  files.set(key, input.text);
  const by = (input.by ?? stack.people.admin).id;
  const { rows } = await stack.pool.query<{ id: string }>(
    input.documentId
      ? `UPDATE know.document SET version = version + 1, status = 'pending', object_key = $2,
                uploaded_by = $3 WHERE id = $1 RETURNING id`
      : `INSERT INTO know.document (tenant_id, title, source_type, classification, acl_scope_type,
           acl_scope_ids, status, object_key, file_type, created_by, uploaded_by)
         VALUES ($1, 'هویت بصری', 'upload', 'internal', 'tenant', '{}', 'pending', $2, 'md', $3, $3)
         RETURNING id`,
    [input.documentId ?? stack.tenant, key, by],
  );
  await ingest();
  return String(rows[0]?.id);
}

/** The versions of `documentId` that answer QUESTION (`candidates`: as the gate's run). */
async function answering(candidates = false) {
  const admin = stack.people.admin;
  const principal = { kind: 'user' as const, subject: admin.subject, groups: [] };
  const access = await loadAccess(stack.pool, { ...principal, tenantId: stack.tenant });
  const hits = await retrieve({ pool: stack.pool, embed }, access, QUESTION, {
    mode: 'text',
    candidates,
  });
  return hits.filter((hit) => hit.document_id === documentId).map((hit) => hit.doc_version);
}

const documentOf = async (id: string) =>
  (
    await stack.pool.query<{
      status: string;
      version: number;
      gate_run_id: string | null;
      failure_reason: string | null;
    }>('SELECT status, version, gate_run_id, failure_reason FROM know.document WHERE id = $1', [id])
  ).rows[0];

const gateRuns = async () =>
  (
    await stack.pool.query<{ id: string; status: string; started_by: string; target: object }>(
      `SELECT id, status, started_by, target FROM eval.run
        WHERE tenant_id = $1 AND knowledge_candidates ORDER BY created_at`,
      [stack.tenant],
    )
  ).rows;

async function setGate(enabled: boolean) {
  const value = JSON.stringify({ enabled, suite_key: 'runs' });
  const updated = await stack.pool.query(
    'UPDATE conf.value SET value = $3 WHERE key = $1 AND tenant_id = $2',
    [KNOWLEDGE_GATE_KEY, stack.tenant, value],
  );
  if (!updated.rowCount)
    await stack.pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
       VALUES ($1, $2, 'prod', $3, 1, 'active', $4)`,
      [KNOWLEDGE_GATE_KEY, stack.tenant, value, randomUUID()],
    );
}

/** Completes a run as the eval-service would: every item done with one expectation score. */
async function finishRun(runId: string, score: number) {
  await stack.pool.query(
    `UPDATE eval.run SET status = 'completed', started_at = now(), finished_at = now()
      WHERE id = $1`,
    [runId],
  );
  const items = await stack.pool.query<{ id: string }>(
    `UPDATE eval.run_item SET status = 'done', attempt = 1, outcome = 'pass', finished_at = now()
      WHERE run_id = $1 RETURNING id`,
    [runId],
  );
  for (const item of items.rows)
    await stack.pool.query(
      `INSERT INTO eval.judgement (tenant_id, run_item_id, round, judge, status, score, reason,
                                   prompt_version)
       VALUES ($1, $2, 1, 'expectation', 'scored', $3, 'seeded', 1)`,
      [stack.tenant, item.id, score],
    );
}

async function approveBaseline(suiteId: string) {
  const send = sendAs(stack);
  const rubric = { judges: { expectation: {} }, checks: {}, gate: { min_cases: 4 } };
  await send(stack.people.admin, 'POST', `/eval/suites/${suiteId}/rubrics`, { rubric });
  const { rows } = await stack.pool.query<{ id: string }>(
    `INSERT INTO eval.run (tenant_id, suite_id, suite_version_id, rubric_version_id, target,
                           started_by)
     SELECT $1, $2, sv.id, rv.id, '{"adapter":"local_chat"}', $3
       FROM eval.suite_version sv JOIN eval.rubric_version rv ON rv.suite_id = sv.suite_id
      WHERE sv.suite_id = $2 AND sv.number = 1 AND rv.number = 2 RETURNING id`,
    [stack.tenant, suiteId, stack.people.admin.id],
  );
  const runId = String(rows[0]?.id);
  await stack.pool.query(
    `INSERT INTO eval.run_item (tenant_id, run_id, case_id, ordinal)
     SELECT c.tenant_id, $1, c.id, c.ordinal FROM eval.test_case c
       JOIN eval.suite_version sv ON sv.id = c.suite_version_id
      WHERE sv.suite_id = $2 AND sv.number = 1`,
    [runId, suiteId],
  );
  await finishRun(runId, 4);
  const approver = await createPerson(stack.pool, issuer, {
    tenantId: stack.tenant,
    role: 'ai_admin',
  });
  const approved = await send(approver, 'POST', `/eval/suites/${suiteId}/baseline`, {
    run_id: runId,
  });
  expect(approved.body).toMatchObject({ run_id: runId });
}

beforeAll(async () => {
  stack = await startEvalRunStack(issuer);
  await syncDefinitions(stack.pool, CATALOG);
  await approveBaseline(await seedSuite(stack));
  uploader = await createPerson(stack.pool, issuer, {
    tenantId: stack.tenant,
    role: 'ai_admin',
  });
}, 600_000);

afterAll(async () => {
  await stack?.close();
}, 120_000);

describe('knowledge gate (T-421)', () => {
  it('off: a new version is searchable at once and no run starts', async () => {
    documentId = await upload({ text: `${QUESTION}: آبی` });
    expect(await documentOf(documentId)).toMatchObject({ status: 'indexed', version: 1 });
    expect(await answering()).toEqual([1]);
    await gateStep();
    expect(await gateRuns()).toEqual([]);
  });

  it('on: the new version waits for its run; a passing run makes it the only one answering', async () => {
    await setGate(true);
    await upload({ text: `${QUESTION}: سبز`, documentId });
    expect(await documentOf(documentId)).toMatchObject({ status: 'pending_eval', version: 2 });
    expect(await answering()).toEqual([1]);
    expect((await answering(true)).sort()).toEqual([1, 2]);
    await gateStep();
    const [run] = await gateRuns();
    expect(run).toMatchObject({ status: 'queued', started_by: stack.people.admin.id });
    expect(run?.target).toEqual({ adapter: 'local_chat' });
    expect(await documentOf(documentId)).toMatchObject({ gate_run_id: run?.id });
    // a version indexed while the run is open waits for the next run (debounce)
    const later = await upload({ text: 'سند دیگر' });
    await gateStep();
    expect(await gateRuns()).toHaveLength(1);
    expect(await documentOf(later)).toMatchObject({ status: 'pending_eval', gate_run_id: null });
    await finishRun(String(run?.id), 5);
    await gateStep();
    expect(await documentOf(documentId)).toMatchObject({ status: 'indexed', version: 2 });
    expect(await answering()).toEqual([2]);
    const runs = await gateRuns();
    expect(runs).toHaveLength(2);
    expect(await documentOf(later)).toMatchObject({ gate_run_id: runs[1]?.id });
    await finishRun(String(runs[1]?.id), 5);
    await gateStep();
    expect(await documentOf(later)).toMatchObject({ status: 'indexed' });
  });

  it('a failing run keeps the version out, the previous one answers, people are told', async () => {
    await upload({ text: `${QUESTION}: قرمز`, documentId, by: uploader });
    await gateStep();
    const run = (await gateRuns()).at(-1);
    expect(await documentOf(documentId)).toMatchObject({ gate_run_id: run?.id, version: 3 });
    await finishRun(String(run?.id), 1);
    await gateStep();
    expect(await documentOf(documentId)).toMatchObject({
      status: 'eval_failed',
      failure_reason: 'eval_gate_failed',
    });
    expect(await answering()).toEqual([2]);
    expect(await answering(true)).toEqual([2]);
    const outbox = await stack.pool.query<{ event_type: string; payload: Record<string, unknown> }>(
      `SELECT event_type, payload FROM evnt.outbox
        WHERE aggregate_id = $1 AND event_type IN ('notification.requested.v1',
              'knowledge.document.gated.v1')
        ORDER BY event_type, payload::text`,
      [documentId],
    );
    expect(outbox.rows.map((row) => row.payload)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ passed: false, version: 3, run_id: run?.id }),
        { to_group: 'lavin-ai-admins', template: 'knowledge.gate_failed', document_id: documentId },
        { to_users: [uploader.id], template: 'knowledge.gate_failed', document_id: documentId },
      ]),
    );
    const audit = await stack.pool.query(
      `SELECT changes FROM logs.audit_event
        WHERE entity_id = $1 AND action = 'ai.knowledge.gate_failed'`,
      [documentId],
    );
    expect(audit.rows).toEqual([
      { changes: { version: 3, run_id: run?.id, verdict: 'eval_failed' } },
    ]);
  });

  it('turning the gate off releases the waiting version', async () => {
    await upload({ text: `${QUESTION}: زرد`, documentId });
    await gateStep();
    const runs = (await gateRuns()).length;
    await setGate(false);
    await gateStep();
    expect(await documentOf(documentId)).toMatchObject({ status: 'indexed', version: 4 });
    expect(await answering()).toEqual([4]);
    expect(await gateRuns()).toHaveLength(runs);
  });
});
