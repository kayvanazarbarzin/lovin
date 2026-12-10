// Proposing an AI change release (T-407): a candidate prompt version, the golden set to run against
// and the rollout (stages ending at 100 %, monitoring window and thresholds, optional pilot team).
// One transaction: the candidate (locked by key, still `candidate`, no other open release for the
// key), the golden-set run started with the proposer's own access (local_chat with that exact
// version; injected from the eval module), the release row, audit + `ai.release.changed.v1` —
// which makes the worker start BPM-AI-CHANGE-01.
import type { Access } from '@lavin/authz';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { insertRelease, recordRelease, type ReleaseRow } from './release-repo.ts';
import * as repo from './repo.ts';
import type { PromptDetail } from './schema.ts';

export const proposeBody = z.strictObject({
  prompt_version_id: z.uuid(),
  suite_id: z.uuid(),
  suite_version: z.int().min(1).optional(),
  rubric_version: z.int().min(1).optional(),
  stages: z
    .array(z.int().min(1).max(100))
    .min(1)
    .max(5)
    .refine((list) => list.every((share, index) => index === 0 || share > (list[index - 1] ?? 0)))
    .refine((list) => list.at(-1) === 100, 'the last stage must be 100')
    .default([10, 100]),
  monitor: z
    .strictObject({
      window_seconds: z.int().min(1).max(604_800).default(3600),
      min_answers: z.int().min(0).max(100_000).default(20),
      max_flag_rate: z.number().min(0).max(1).default(0.2),
      max_refusal_rate: z.number().min(0).max(1).default(0.5),
    })
    .prefault({}),
  pilot_team_id: z.uuid().optional(),
  budget: z
    .strictObject({
      tokens: z.int().min(1).max(1_000_000_000).optional(),
      items: z.int().min(1).max(10_000).optional(),
      seconds: z.int().min(1).max(604_800).optional(),
    })
    .default({}),
});
export type ProposeBody = z.output<typeof proposeBody>;

export interface ReleaseCaller {
  access: Access;
  actorId: string;
  correlationId: string;
}

/** The eval module's `startRun` (injected by server.ts: eval already imports this module). */
export type EvalRunStarter = (
  tx: ClientBase,
  actor: ReleaseCaller,
  input: {
    suiteId: string;
    suiteVersion?: number | undefined;
    rubricVersion?: number | undefined;
    target: unknown;
    budget: ProposeBody['budget'];
  },
) => Promise<{ status: number; code: string } | { run: { id: string } }>;

type Refusal = { status: 404 | 409 | 422; code: string };
const EDIT = 'ai.prompt.edit';
const OPEN = `'evaluating', 'awaiting_approval', 'approved', 'staged'`;

async function preconditions(
  tx: ClientBase,
  caller: ReleaseCaller,
  body: ProposeBody,
): Promise<Refusal | { candidate: PromptDetail }> {
  const tenantId = caller.access.tenantId;
  const found = await repo.findPrompt(tx, caller.access, body.prompt_version_id, EDIT);
  if (!found) return { status: 404, code: 'PROMPT_NOT_FOUND' };
  await repo.lockKey(tx, tenantId, found.key);
  const candidate = await repo.versionById(tx, tenantId, found.id);
  if (candidate?.status !== 'candidate') return { status: 409, code: 'PROMPT_NOT_CANDIDATE' };
  const open = await tx.query(
    `SELECT 1 FROM aiml.prompt_release WHERE tenant_id = $1 AND prompt_key = $2
        AND status IN (${OPEN})`,
    [tenantId, candidate.key],
  );
  if (open.rowCount) return { status: 409, code: 'RELEASE_OPEN' };
  if (body.pilot_team_id) {
    const team = await tx.query('SELECT 1 FROM orgs.team WHERE id = $1 AND tenant_id = $2', [
      body.pilot_team_id,
      tenantId,
    ]);
    if (!team.rowCount) return { status: 422, code: 'UNKNOWN_TEAM' };
  }
  return { candidate };
}

export async function proposeRelease(
  tx: ClientBase,
  caller: ReleaseCaller,
  input: { body: ProposeBody; startEvalRun: EvalRunStarter },
): Promise<Refusal | { release: ReleaseRow }> {
  const { body } = input;
  const ready = await preconditions(tx, caller, body);
  if ('code' in ready) return ready;
  const { candidate } = ready;
  const started = await input.startEvalRun(tx, caller, {
    suiteId: body.suite_id,
    suiteVersion: body.suite_version,
    rubricVersion: body.rubric_version,
    target: { adapter: 'local_chat', prompt_version_id: candidate.id },
    budget: body.budget,
  });
  if ('code' in started) return { status: started.status as Refusal['status'], code: started.code };
  const tenantId = caller.access.tenantId;
  const previous = await repo.activeVersion(tx, tenantId, candidate.key);
  const release = await insertRelease(tx, {
    tenant_id: tenantId,
    prompt_key: candidate.key,
    candidate_id: candidate.id,
    previous_id: previous?.id ?? null,
    suite_id: body.suite_id,
    eval_run_id: started.run.id,
    stages: body.stages,
    monitor: body.monitor,
    pilot_team_id: body.pilot_team_id ?? null,
    proposed_by: caller.actorId,
  });
  const actor = { type: 'user' as const, id: caller.actorId, correlationId: caller.correlationId };
  const changes = { eval_run_id: started.run.id, candidate_id: candidate.id };
  await recordRelease(tx, actor, { row: release, action: 'ai.release.propose', changes });
  return { release };
}
