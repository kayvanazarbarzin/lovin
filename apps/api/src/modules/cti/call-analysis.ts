// Call analysis jobs (T-523, PRD CTI-008 / AI-009), run by apps/worker. For tenants with
// `feature.cti.call_analysis` on, every call transcript waiting for or past review gets an analysis
// row, queued again when a person saves a newer version. One job at a time is claimed (lease, at
// most two attempts): the redacted text of that version goes to the local model through the
// registered prompt `cti.call_analysis` (ai module), and the summary (redacted again), sentiment and
// complaint label are stored with the model and prompt version. A complaint is only a suggestion:
// nothing here opens a case (call-analyses.ts, a person's decision). When the gateway refuses (no
// active prompt, a remote provider not allowed) or the flag is off again, no attempt is spent and
// the tenant's waiting analyses wait too; a failing gateway also pauses them, but spends the call's
// attempt (see GATEWAY_TRIES). Logs and errors carry ids and codes, never text.
import { randomUUID } from 'node:crypto';
import { isFeatureEnabled } from '@lavin/settings';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import {
  analyzeCall,
  CALL_ANALYSIS_PROMPT,
  GatewayError,
  promptVersionOf,
  type AiGateway,
  type CallAnalysis,
} from '../ai/index.ts';
import { writeAudit } from '../audit/index.ts';
import { TRANSCRIPT_LIVE } from './call-transcripts.ts';
import { redactSegments } from './redact.ts';

export const ANALYSIS_FEATURE = 'feature.cti.call_analysis';

export interface CallAnalysisDeps {
  pool: Pool;
  gateway: AiGateway;
}

interface Job {
  id: string;
  tenant_id: string;
  transcript_id: string;
  transcript_version: number;
  attempts: number;
  /** Claimed again after its lease ran out: the worker stopped during the try. */
  reclaimed: boolean;
}

const MAX_ATTEMPTS = 2;
/**
 * Not about this call (codes as the ai module's chat client names them): how long the tenant's
 * waiting analyses wait. AI_GATEWAY_FAILED is one code for an unreachable gateway, a provider that
 * is not configured and a model that failed on this very call, so only that one spends the call's
 * attempt — up to GATEWAY_TRIES, about an hour of pauses for this call alone — and the others do not.
 */
const PAUSES: Readonly<Record<string, string>> = {
  AI_PROMPT_NOT_ACTIVE: '15 minutes',
  REMOTE_PROVIDER_REFUSED: '15 minutes',
  FEATURE_DISABLED: '15 minutes',
  AI_GATEWAY_FAILED: '5 minutes',
};
const GATEWAY_FAILED = 'AI_GATEWAY_FAILED';
const GATEWAY_TRIES = 12;
const FINAL = new Set(['TRANSCRIPT_GONE', 'TRANSCRIPT_EMPTY']);
const RETRY_AFTER = '10 minutes';
// Oldest first: a call that was just tried goes to the back of the line.
const CLAIM = `
  WITH next AS (
    SELECT id, status = 'running' AS reclaimed FROM call.analysis
     WHERE (status = 'queued' AND (lease_until IS NULL OR lease_until <= now()))
        OR (status = 'running' AND lease_until <= now())
     ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED)
  UPDATE call.analysis a SET status = 'running', attempts = a.attempts + 1, updated_at = now(),
         lease_until = now() + interval '30 minutes'
    FROM next WHERE a.id = next.id
  RETURNING a.id, a.tenant_id, a.transcript_id, a.transcript_version, a.attempts, next.reclaimed`;

/** Queues an analysis for each transcript without one, or with an older version; returns how many. */
export async function queueCallAnalyses(pool: Pool, batch = 100) {
  const { rows: tenants } = await pool.query<{ id: string }>('SELECT id FROM orgs.tenant');
  let queued = 0;
  for (const tenant of tenants) {
    if (!(await isFeatureEnabled(pool, tenant.id, ANALYSIS_FEATURE))) continue;
    const { rowCount } = await pool.query(
      `INSERT INTO call.analysis (tenant_id, transcript_id, call_id, transcript_version)
       SELECT t.tenant_id, t.id, t.call_id, t.current_version
         FROM call.transcript t LEFT JOIN call.analysis a ON a.transcript_id = t.id
        WHERE t.tenant_id = $1 AND t.status IN ('review', 'reviewed') AND t.current_version >= 1
          AND (a.id IS NULL OR (a.transcript_version < t.current_version AND a.status <> 'running'))
        LIMIT $2
       ON CONFLICT (transcript_id) DO UPDATE
          SET status = 'queued', transcript_version = EXCLUDED.transcript_version, attempts = 0,
              error = NULL, lease_until = NULL, summary = NULL, sentiment = NULL, complaint = NULL,
              ai = NULL, version = call.analysis.version + 1, updated_at = now()
        WHERE call.analysis.status <> 'running'`,
      [tenant.id, batch],
    );
    queued += rowCount ?? 0;
  }
  return queued;
}

/** The tenant's other waiting analyses wait too, keeping their place in line. */
async function pauseTenant(pool: Pool, job: Job, wait: string) {
  await pool.query(
    `UPDATE call.analysis SET lease_until = now() + $3::interval
      WHERE tenant_id = $2 AND id <> $1 AND status = 'queued'
        AND coalesce(lease_until, now()) < now() + $3::interval`,
    [job.id, job.tenant_id, wait],
  );
}

/** Puts a running job back for a later try or fails it; pauses the tenant's queue when it is not about the call. */
async function settle(pool: Pool, job: Job, code: string) {
  const wait = PAUSES[code];
  if (wait) await pauseTenant(pool, job, wait);
  const refund = wait !== undefined && code !== GATEWAY_FAILED;
  const limit = code === GATEWAY_FAILED ? GATEWAY_TRIES : MAX_ATTEMPTS;
  const final = !refund && (FINAL.has(code) || job.attempts >= limit);
  await pool.query(
    `UPDATE call.analysis SET status = $2, error = $3, updated_at = now(),
            attempts = attempts - $5::int,
            lease_until = CASE WHEN $2::text = 'queued' THEN now() + $4::interval END
      WHERE id = $1 AND status = 'running'`,
    [job.id, final ? 'failed' : 'queued', final ? code : null, wait ?? RETRY_AFTER, refund ? 1 : 0],
  );
}

/** The redacted text of the job's transcript version, one segment a line; null when it is gone. */
async function transcriptText(pool: Pool, job: Job) {
  const { rows } = await pool.query<{ segments: { text: string }[] }>(
    `SELECT v.segments FROM call.transcript t
       JOIN call.recording r ON r.id = t.recording_id
       JOIN call.transcript_version v ON v.transcript_id = t.id AND v.number = $2
      WHERE t.id = $1 AND t.status IN ('review', 'reviewed') AND ${TRANSCRIPT_LIVE}`,
    [job.transcript_id, job.transcript_version],
  );
  return rows[0]?.segments.map((segment) => segment.text).join('\n') ?? null;
}

async function store(pool: Pool, job: Job, result: CallAnalysis) {
  const summary = redactSegments([{ text: result.summary }]).segments[0]?.text ?? '';
  const ai = {
    model_version: result.modelVersion,
    prompt_key: CALL_ANALYSIS_PROMPT,
    prompt_version: await promptVersionOf(pool, result.traceId),
    trace_id: result.traceId,
    truncated: result.truncated,
  };
  await transaction(pool, async (tx) => {
    const { rowCount } = await tx.query(
      `UPDATE call.analysis SET status = 'done', summary = $2, sentiment = $3, complaint = $4,
              ai = $5, error = NULL, lease_until = NULL, version = version + 1, updated_at = now()
        WHERE id = $1 AND status = 'running'`,
      [job.id, summary, result.sentiment, result.complaint, JSON.stringify(ai)],
    );
    if (!rowCount) return; // removed with its transcript meanwhile
    await writeAudit(tx, {
      tenant_id: job.tenant_id,
      actor_type: 'system',
      actor_id: 'call-analysis',
      action: 'cti.call_analysis.created',
      entity_type: 'cti.call_analysis',
      entity_id: job.id,
      changes: {
        transcript_version: job.transcript_version,
        complaint: result.complaint,
        trace_id: result.traceId,
      },
      outcome: 'success',
      correlation_id: randomUUID(),
    });
  });
}

async function analyze(deps: CallAnalysisDeps, job: Job) {
  if (!(await isFeatureEnabled(deps.pool, job.tenant_id, ANALYSIS_FEATURE)))
    return 'FEATURE_DISABLED';
  const text = await transcriptText(deps.pool, job);
  if (text === null) return 'TRANSCRIPT_GONE';
  if (!text.trim()) return 'TRANSCRIPT_EMPTY';
  try {
    return await analyzeCall(deps.gateway, { text, correlationId: job.id });
  } catch (error) {
    if (error instanceof GatewayError) return error.code;
    throw error;
  }
}

/** Analyses the waiting call transcript updated longest ago; false when none is waiting. */
export async function runCallAnalysis(deps: CallAnalysisDeps) {
  const job = (await deps.pool.query<Job>(CLAIM)).rows[0];
  if (!job) return false;
  if (job.reclaimed && job.attempts > MAX_ATTEMPTS) {
    await settle(deps.pool, job, 'ANALYSIS_TIMEOUT');
    return true;
  }
  try {
    const result = await analyze(deps, job);
    if (typeof result === 'string') await settle(deps.pool, job, result);
    else await store(deps.pool, job, result);
  } catch (error) {
    await settle(deps.pool, job, 'ANALYSIS_FAILED');
    throw error;
  }
  return true;
}
