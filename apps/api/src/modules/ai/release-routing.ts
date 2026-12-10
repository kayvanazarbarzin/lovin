// Staged routing and monitoring of an AI change release (BPM-AI-CHANGE-01, T-407). While a release is
// `staged` below 100 %, the chat core answers with the candidate version for a stable `share` % of
// routing keys (a user, or a channel conversation) and for every member of its pilot team; the rest
// keep the active version. At 100 % the candidate is the active version, so no routing is needed.
// Monitoring reads the candidate's answers (`aiml.response_trace`) in the stage window: the share
// with a guardrail intervention and the share refused; a breach is a rate above the release's
// threshold once at least `min_answers` answers exist.
import { createHash } from 'node:crypto';
import type { Queryable } from '@lavin/events';
import type { Monitor } from './release-repo.ts';

/** Output-guard interventions on a model answer (assist/responder output filter). */
export const GUARD_FLAGS = [
  'uncited_claim_removed',
  'policy_filtered',
  'pii_masked',
  'forbidden_word_removed',
];
/** The answer was turned into a refusal. */
export const REFUSAL_FLAGS = ['not_in_sources', 'policy_refusal'];

/** 0–99, stable for a routing key. */
export function bucketOf(routingKey: string) {
  return createHash('sha256').update(routingKey).digest().readUInt32BE(0) % 100;
}

/** The staged candidate version this routing key gets, or undefined for the active version. */
export async function stagedVersion(
  db: Queryable,
  input: { tenantId: string; key: string; routingKey: string; teamIds: string[] },
) {
  const { rows } = await db.query<{ candidate_id: string; share: number; pilot_team_id: string }>(
    `SELECT candidate_id, share, pilot_team_id FROM aiml.prompt_release
      WHERE tenant_id = $1 AND prompt_key = $2 AND status = 'staged' AND share < 100`,
    [input.tenantId, input.key],
  );
  const release = rows[0];
  if (!release) return undefined;
  const pilot = release.pilot_team_id !== null && input.teamIds.includes(release.pilot_team_id);
  return pilot || bucketOf(input.routingKey) < release.share ? release.candidate_id : undefined;
}

export interface StageMetrics {
  answers: number;
  flagged: number;
  refused: number;
  breach: 'flag_rate' | 'refusal_rate' | null;
  enough: boolean;
}

export async function stageMetrics(
  db: Queryable,
  input: { tenantId: string; versionId: string; since: Date; monitor: Monitor },
): Promise<StageMetrics> {
  const { rows } = await db.query<{ answers: number; flagged: number; refused: number }>(
    `SELECT count(*)::int AS answers,
            count(*) FILTER (WHERE safety_flags && $4::text[])::int AS flagged,
            count(*) FILTER (WHERE safety_flags && $5::text[])::int AS refused
       FROM aiml.response_trace
      WHERE tenant_id = $1 AND prompt_version_id = $2 AND created_at >= $3`,
    [input.tenantId, input.versionId, input.since, GUARD_FLAGS, REFUSAL_FLAGS],
  );
  const { answers, flagged, refused } = rows[0] ?? { answers: 0, flagged: 0, refused: 0 };
  const { monitor } = input;
  const enough = answers >= monitor.min_answers;
  const rate = (count: number) => (answers ? count / answers : 0);
  const breach = !enough
    ? null
    : rate(flagged) > monitor.max_flag_rate
      ? 'flag_rate'
      : rate(refused) > monitor.max_refusal_rate
        ? 'refusal_rate'
        : null;
  return { answers, flagged, refused, breach, enough };
}
