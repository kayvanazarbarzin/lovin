// Call transcription jobs (T-522, CTI-008, ADR-010 §3/§5), run by apps/worker. A transcript row is
// queued for every sealed recording of a tenant with `feature.cti.transcription` on whose call
// the tenant's queue policy (cti.transcription_queues) allows. One job at a time is claimed (lease,
// at most two attempts): the sealed recording is opened and converted to 16 kHz mono in memory
// (decrypted audio never touches the disk) and sent to the AI gateway's speech to text. The redacted
// segments become version 1, waiting for review. Logs and errors carry ids and codes, never text.
// When the service refuses (budget used up, not configured, unreachable) no attempt is spent and the
// tenant's other waiting calls wait too; a recording that cannot be transcribed fails at once.
import { randomUUID } from 'node:crypto';
import { openFile, type ObjectStore } from '@lavin/files';
import { isFeatureEnabled, readTranscriptionQueues, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { GatewayError, transcribeFile, type AiGateway, type Transcription } from '../ai/index.ts';
import { writeAudit } from '../audit/index.ts';
import { addCallVersion, TRANSCRIPTION_FEATURE } from './call-transcripts.ts';
import { speechWav } from './speech-wav.ts';

export interface CallTranscriptionDeps {
  pool: Pool;
  store: ObjectStore;
  kek: Kek;
  gateway: AiGateway;
  /** How long speech to text may take (default two hours). */
  timeoutMs?: number;
}

interface Job {
  id: string;
  tenant_id: string;
  recording_id: string;
  attempts: number;
}

const MAX_ATTEMPTS = 2;
const STT_WAIT_MS = 2 * 3600_000;
/** The service, not the recording, refused: how long the tenant's waiting calls wait. */
const PAUSES: Readonly<Record<string, string>> = {
  STT_BUDGET_EXCEEDED: '1 hour',
  PROVIDER_NOT_CONFIGURED: '15 minutes',
  AI_GATEWAY_FAILED: '5 minutes',
};
/** The recording itself cannot be transcribed: no second attempt. */
const FINAL = new Set([
  'RECORDING_GONE',
  'RECORDING_FORMAT_UNSUPPORTED',
  'RECORDING_TOO_LONG',
  'STT_UNSUPPORTED_AUDIO',
  'STT_AUDIO_TOO_LONG',
]);
const RETRY_AFTER = '10 minutes';
const CLAIM = `
  UPDATE call.transcript SET status = 'running', attempts = attempts + 1, updated_at = now(),
         lease_until = now() + make_interval(secs => $1::double precision / 1000)
   WHERE id = (SELECT id FROM call.transcript
                WHERE (status = 'queued' AND (lease_until IS NULL OR lease_until <= now()))
                   OR (status = 'running' AND lease_until <= now())
                ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING id, tenant_id, recording_id, attempts`;

/** Queues transcripts for the allowed sealed recordings that have none; returns how many. */
export async function queueCallTranscripts(pool: Pool, batch = 100) {
  const { rows: tenants } = await pool.query<{ id: string }>('SELECT id FROM orgs.tenant');
  let queued = 0;
  for (const tenant of tenants) {
    if (!(await isFeatureEnabled(pool, tenant.id, TRANSCRIPTION_FEATURE))) continue;
    const queues = await readTranscriptionQueues(pool, tenant.id);
    const { rowCount } = await pool.query(
      `INSERT INTO call.transcript (tenant_id, recording_id, call_id)
       SELECT r.tenant_id, r.id, r.call_id FROM call.recording r JOIN call.call c ON c.id = r.call_id
        WHERE r.tenant_id = $1 AND r.storage = 'object_store' AND r.deleted_at IS NULL
          AND r.retain_until > now() AND ($2::text[] IS NULL OR c.queue = ANY($2))
          AND NOT EXISTS (SELECT 1 FROM call.transcript t WHERE t.recording_id = r.id)
        LIMIT $3
       ON CONFLICT (recording_id) DO NOTHING`,
      [tenant.id, queues, batch],
    );
    queued += rowCount ?? 0;
  }
  return queued;
}

/** Puts a running job back for a later try, fails it, or pauses the tenant's waiting calls. */
async function settle(pool: Pool, job: Job, code: string) {
  const wait = PAUSES[code];
  if (wait) {
    await pool.query(
      `UPDATE call.transcript SET status = 'queued', updated_at = now(),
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
    `UPDATE call.transcript SET status = $2, error = $3, updated_at = now(),
            lease_until = CASE WHEN $2::text = 'queued' THEN now() + $4::interval END
      WHERE id = $1 AND status = 'running'`,
    [job.id, final ? 'failed' : 'queued', final ? code : null, RETRY_AFTER],
  );
}

async function hear(deps: CallTranscriptionDeps, job: Job) {
  const { rows } = await deps.pool.query<{ locator: string; wrapped_dek: Buffer; kek_id: string }>(
    `SELECT locator, wrapped_dek, kek_id FROM call.recording
      WHERE id = $1 AND storage = 'object_store' AND deleted_at IS NULL AND retain_until > now()`,
    [job.recording_id],
  );
  const recording = rows[0];
  if (!recording) return 'RECORDING_GONE';
  const sealed = {
    body: await deps.store.get(recording.locator),
    wrappedKey: recording.wrapped_dek,
    kekId: recording.kek_id,
  };
  const audio = speechWav(openFile(deps.kek, sealed, recording.locator));
  const timeoutMs = deps.timeoutMs ?? STT_WAIT_MS;
  await deps.pool.query(
    `UPDATE call.transcript SET lease_until = now() + make_interval(secs => $2::double precision / 1000)
      WHERE id = $1`,
    [job.id, timeoutMs + 60_000],
  );
  try {
    return await transcribeFile(deps.gateway, { audio, correlationId: job.id, timeoutMs });
  } catch (error) {
    if (error instanceof GatewayError) return error.code;
    throw error;
  }
}

async function store(pool: Pool, job: Job, heard: Transcription) {
  await transaction(pool, async (tx) => {
    const { rows } = await tx.query<{ current_version: number }>(
      "SELECT current_version FROM call.transcript WHERE id = $1 AND status = 'running' FOR UPDATE",
      [job.id],
    );
    const current = rows[0]?.current_version;
    if (current === undefined) return; // removed with its recording meanwhile
    const transcript = { id: job.id, tenant_id: job.tenant_id, current_version: current };
    const stt = { segments: heard.segments, origin: 'stt', userId: null } as const;
    const added = await addCallVersion(tx, transcript, stt);
    const ai = { model_version: heard.model_version, trace_id: heard.trace_id };
    await tx.query(
      `UPDATE call.transcript SET status = 'review', current_version = $2, version = version + 1,
         ai = $3, error = NULL, lease_until = NULL, updated_at = now() WHERE id = $1`,
      [job.id, added.number, JSON.stringify({ ...ai, audio_seconds: heard.audio_seconds })],
    );
    await writeAudit(tx, {
      tenant_id: job.tenant_id,
      actor_type: 'system',
      actor_id: 'call-transcription',
      action: 'cti.transcript.created',
      entity_type: 'cti.transcript',
      entity_id: job.id,
      changes: {
        version: added.number,
        segments: heard.segments.length,
        redactions: added.redactions,
        trace_id: heard.trace_id,
      },
      outcome: 'success',
      correlation_id: randomUUID(),
    });
  });
}

/** Transcribes the oldest waiting call; false when none is waiting. */
export async function runCallTranscription(deps: CallTranscriptionDeps) {
  const leaseMs = (deps.timeoutMs ?? STT_WAIT_MS) + 60_000;
  const job = (await deps.pool.query<Job>(CLAIM, [leaseMs])).rows[0];
  if (!job) return false;
  if (job.attempts > MAX_ATTEMPTS) {
    await settle(deps.pool, job, 'TRANSCRIPTION_TIMEOUT');
    return true;
  }
  try {
    const heard = await hear(deps, job);
    if (typeof heard === 'string') await settle(deps.pool, job, heard);
    else await store(deps.pool, job, heard);
  } catch (error) {
    // Coded refusals (an unsupported format) fail like a refused call; anything else is rethrown
    // after the job is settled, so the worker logs it.
    const coded = error instanceof Error && /^[A-Z][A-Z_]+$/.test(error.message);
    await settle(deps.pool, job, coded ? error.message : 'TRANSCRIPTION_FAILED');
    if (!coded) throw error;
  }
  return true;
}
