// Call analysis jobs (T-523, PRD CTI-008 / AI-009), run by apps/worker. For tenants with
// `feature.cti.call_analysis` on, every call transcript waiting for or past review gets an analysis
// row, queued again when a person saves a newer version. One job at a time is claimed (lease, at
// most two attempts): the redacted text of that version goes to the local model through the
// registered prompt `cti.call_analysis` (ai module), and the summary (redacted again), sentiment and
// complaint label are stored with the model and prompt version. A complaint is only a suggestion:
// nothing here opens a case (call-analyses.ts, a person's decision). When the gateway refuses (no
// active prompt, no provider, unreachable) no attempt is spent and the tenant's waiting analyses
// wait too. Logs and errors carry ids and codes, never text.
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
}

const MAX_ATTEMPTS = 2;
/**
 * The gateway, not the call, refused (codes as the ai module's chat client names them): how long the
 * tenant's waiting analyses wait. AI_GATEWAY_FAILED covers an unreachable gateway, a provider that
 * is not configured and a model that failed: none spends an attempt, so an outage never fails calls,
 * and one call the model keeps failing on comes back every five minutes, not in a loop.
 */
const PAUSES: Readonly<Record<string, string>> = {
  AI_PROMPT_NOT_ACTIVE: '15 minutes',
  REMOTE_PROVIDER_REFUSED: '15 minutes',
  AI_GATEWAY_FAILED: '5 minutes',
};
const FINAL = new Set(['TRANSCRIPT_GONE', 'TRANSCRIPT_EMPTY']);
const RETRY_AFTER = '10 minutes';
const CLAIM = `
  UPDATE call.analysis SET status = 'running', attempts = attempts + 1, updated_at = now(),
         lease_until = now() + interval '30 minutes'
   WHERE id = (SELECT id FROM call.analysis
                WHERE (status = 'queued' AND (lease_until IS NULL OR lease_until <= now()))
                   OR (status = 'running' AND lease_until <= now())
                ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING id, tenant_id, transcript_id, transcript_version, attempts`;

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
              error = NULL, lease_until = NULL, version = call.analysis.version + 1, updated_at = now()
        WHERE call.analysis.status <> 'running'`,
      [tenant.id, batch],
    );
    queued += rowCount ?? 0;
  }
  return queued;
}

/** Puts a running job back for a later try, fails it, or pauses the tenant's waiting analyses. */
async function settle(pool: Pool, job: Job, code: string) {
  const wait = PAUSES[code];
  if (wait) {
    await pool.query(
      `UPDATE call.analysis SET status = 'queued', updated_at = now(),
              attempts = attempts - CASE WHEN id = $1 THEN 1 ELSE 0 END,
              lease_until = now() + $3::interval
        WHERE (id = $1 AND status = 'running')
           OR (tenant_id = $2 AND status = 'queued'
               AND coalesce(lease_until, now()) < now() + $3::interval)`,
      [job.id, job.tenant_id, wait],
    );
    return;
  }
  const final = FINAL.has(code) || job.attempts >= MAX_ATTEMPTS;
  await pool.query(
    `UPDATE call.analysis SET status = $2, error = $3, updated_at = now(),
            lease_until = CASE WHEN $2::text = 'queued' THEN now() + $4::interval END
      WHERE id = $1 AND status = 'running'`,
    [job.id, final ? 'failed' : 'queued', final ? code : null, RETRY_AFTER],
  );
}

/** The redacted text of the job's transcript version, one segment a line; null when it is gone. */
async function transcriptText(pool: Pool, job: Job) {
  const { rows } = await pool.query<{ segments: { text: string }[] }>(
    `SELECT v.segments FROM call.transcript t
       JOIN call.transcript_version v ON v.transcript_id = t.id AND v.number = $2
      WHERE t.id = $1 AND t.status IN ('review', 'reviewed')`,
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
  if (job.attempts > MAX_ATTEMPTS) {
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
