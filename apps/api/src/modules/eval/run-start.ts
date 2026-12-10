// Starting a run (T-405, AT-10): checks only — the suite version, the rubric version (no rubric, no
// run: judging is never implicit), the target, the Brand Core snapshot — then the run and one
// queued item per case in one transaction with audit + event. The eval-service does the work.
import { hasPermission } from '@lavin/authz';
import { targetSchema, type Target } from '@lavin/eval-service';
import type { ClientBase } from 'pg';
import { brandVoiceText } from '../content/index.ts';
import type { Actor } from './changes.ts';
import { findRun, recordRunChange, START, type RunRow } from './runs.ts';
import { findSuite } from './suites.ts';

export interface RunStart {
  suiteId: string;
  suiteVersion?: number | undefined;
  rubricVersion?: number | undefined;
  target: unknown;
  budget: { tokens?: number | undefined; items?: number | undefined; seconds?: number | undefined };
  brandId?: string | undefined;
  /** The knowledge gate's run (T-421, never from HTTP): also answers from waiting versions. */
  knowledgeCandidates?: boolean | undefined;
}

type Refusal = { status: 404 | 409 | 422; code: string };

async function versionIds(tx: ClientBase, input: { suiteId: string } & RunStart) {
  const one = async (sql: string, number: number | undefined) =>
    (await tx.query<{ id: string }>(sql, [input.suiteId, number ?? null])).rows[0]?.id;
  const suiteVersion = await one(
    `SELECT v.id FROM eval.suite_version v JOIN eval.suite s ON s.id = v.suite_id
      WHERE v.suite_id = $1 AND v.number = coalesce($2::int, s.current_version)`,
    input.suiteVersion,
  );
  const rubricVersion = await one(
    `SELECT id FROM eval.rubric_version WHERE suite_id = $1 AND number = coalesce($2::int,
       (SELECT max(number) FROM eval.rubric_version WHERE suite_id = $1))`,
    input.rubricVersion,
  );
  return { suiteVersion, rubricVersion };
}

interface Checked {
  target: Target;
  suiteVersion: string;
  rubricVersion: string;
  brandVoice: string | null;
}

async function checked(tx: ClientBase, actor: Actor, input: RunStart): Promise<Refusal | Checked> {
  const target = targetSchema.safeParse(input.target);
  if (!target.success) return { status: 422, code: 'INVALID_TARGET' };
  if (target.data.adapter === 'local_chat' && !hasPermission(actor.access, 'ai.chat.use'))
    return { status: 409, code: 'STARTER_CANNOT_CHAT' };
  const { suiteVersion, rubricVersion } = await versionIds(tx, input);
  if (!suiteVersion) return { status: 422, code: 'UNKNOWN_SUITE_VERSION' };
  if (!rubricVersion) return { status: 422, code: 'RUBRIC_REQUIRED' };
  const brandVoice = input.brandId
    ? await brandVoiceText(tx, { tenantId: actor.access.tenantId, brandId: input.brandId })
    : null;
  if (brandVoice === undefined) return { status: 422, code: 'UNKNOWN_BRAND' };
  return { target: target.data, suiteVersion, rubricVersion, brandVoice };
}

/** The queued run, or why it was refused (404 = suite not in the caller's start scope). */
export async function startRun(
  tx: ClientBase,
  actor: Actor,
  input: RunStart,
): Promise<Refusal | { run: RunRow }> {
  const suite = await findSuite(tx, actor.access, { id: input.suiteId, permission: START });
  if (!suite) return { status: 404, code: 'NOT_FOUND' };
  const ok = await checked(tx, actor, input);
  if ('code' in ok) return ok;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO eval.run (tenant_id, suite_id, suite_version_id, rubric_version_id, target,
       budget, brand_voice, started_by, knowledge_candidates)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [
      actor.access.tenantId,
      suite.id,
      ok.suiteVersion,
      ok.rubricVersion,
      JSON.stringify(ok.target),
      JSON.stringify(input.budget),
      ok.brandVoice,
      actor.actorId,
      input.knowledgeCandidates ?? false,
    ],
  );
  const id = String(rows[0]?.id);
  const items = await tx.query(
    `INSERT INTO eval.run_item (tenant_id, run_id, case_id, ordinal)
     SELECT tenant_id, $1, id, ordinal FROM eval.test_case WHERE suite_version_id = $2`,
    [id, ok.suiteVersion],
  );
  const run = await findRun(tx, actor.access, { id, permission: START });
  if (!run) throw new Error('run not readable after insert');
  const purpose = input.knowledgeCandidates ? { purpose: 'knowledge_gate' } : {};
  const changes = { case_count: items.rowCount ?? 0, adapter: ok.target.adapter, ...purpose };
  await recordRunChange(tx, actor, { run, action: START, changes });
  return { run };
}
