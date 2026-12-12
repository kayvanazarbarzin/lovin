// Scheduled production runs (T-524, PRD EVL-008): when the tenant's production suite has no open
// run and its last production run is older than `run_every_hours`, the samples not yet judged
// become the suite's next version (one case per sample, keyed by the sample id, with a general
// expectation) and one `fixture` run answers each case with the recorded production answer, so
// the suite's rubric judges what customers actually got. The worker has no user: the suite's owner
// adds the version and starts the run, checked and audited as theirs (like the knowledge gate).
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { t } from '@lavin/i18n';
import type { ClientBase } from 'pg';
import type { GoldenCase } from './cases.ts';
import { startRun } from './run-start.ts';
import { addVersion, EDIT, findSuite } from './suites.ts';

/** At most this many samples are judged by one run; the rest wait for the next one. */
export const MAX_RUN_SAMPLES = 500;
const OPEN = ['queued', 'running', 'paused'];

async function ownerOf(tx: ClientBase, input: { tenantId: string; suiteKey: string }) {
  const { rows } = await tx.query<{ id: string; owner_id: string; keycloak_sub: string }>(
    `SELECT s.id, s.owner_id, p.keycloak_sub
       FROM eval.suite s JOIN orgs.user_profile p ON p.id = s.owner_id
      WHERE s.tenant_id = $1 AND s.key = $2 FOR UPDATE OF s`,
    [input.tenantId, input.suiteKey],
  );
  return rows[0];
}

/** True when no production run is open and the last one started `everyHours` ago or more. */
async function due(tx: ClientBase, input: { tenantId: string; everyHours: number }) {
  const { rows } = await tx.query<{ open: boolean | null; recent: boolean | null }>(
    `SELECT bool_or(r.status = ANY($2)) AS open,
            bool_or(r.created_at > now() - make_interval(hours => $3)) AS recent
       FROM eval.run r
      WHERE r.tenant_id = $1
        AND r.id IN (SELECT run_id FROM eval.production_sample WHERE tenant_id = $1)`,
    [input.tenantId, OPEN, input.everyHours],
  );
  return !rows[0]?.open && !rows[0]?.recent;
}

async function waitingSamples(tx: ClientBase, tenantId: string) {
  const { rows } = await tx.query<{
    id: string;
    purpose: string | null;
    question: string;
    answer: string;
  }>(
    `SELECT id, purpose, question, answer FROM eval.production_sample
      WHERE tenant_id = $1 AND run_id IS NULL ORDER BY sampled_at LIMIT $2`,
    [tenantId, MAX_RUN_SAMPLES],
  );
  return rows;
}

const caseOf = (sample: { id: string; purpose: string | null; question: string }): GoldenCase => ({
  key: sample.id,
  category: (sample.purpose ?? 'production').slice(0, 64),
  turns: [{ role: 'user', content: sample.question.slice(0, 4000) }],
  expected: t('eval.production.expected'),
  failure_signals: [],
  must_include: [],
  must_not_include: [],
  weight: 1,
  expected_sources: [],
});

/** Starts the next production run when one is due; null when nothing to do, else run or refusal. */
export async function startProductionRun(
  tx: ClientBase,
  input: { tenantId: string; suiteKey: string; everyHours: number },
) {
  const suite = await ownerOf(tx, input);
  if (!suite) return { status: 404 as const, code: 'UNKNOWN_PRODUCTION_SUITE' };
  if (!(await due(tx, input))) return null;
  const samples = await waitingSamples(tx, input.tenantId);
  if (samples.length === 0) return null;
  const principal = { kind: 'user' as const, subject: suite.keycloak_sub, groups: [] };
  const access = await loadAccess(tx, { ...principal, tenantId: input.tenantId });
  const actor = { access, actorId: suite.owner_id, correlationId: randomUUID() };
  const found = await findSuite(tx, access, { id: suite.id, permission: EDIT });
  if (!found) return { status: 409 as const, code: 'OWNER_CANNOT_EDIT_SUITE' };
  const note = t('eval.production.note');
  await addVersion(tx, actor, {
    suite: found,
    source: 'production',
    note,
    cases: samples.map(caseOf),
  });
  const answers = Object.fromEntries(samples.map((sample) => [sample.id, { text: sample.answer }]));
  const target = { adapter: 'fixture', answers };
  const started = await startRun(tx, actor, { suiteId: suite.id, target, budget: {} });
  if ('code' in started) return started;
  await tx.query('UPDATE eval.production_sample SET run_id = $2 WHERE id = ANY($1::uuid[])', [
    samples.map((sample) => sample.id),
    started.run.id,
  ]);
  return started;
}
