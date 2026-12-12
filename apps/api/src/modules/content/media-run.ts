// The Lavin worker's side of a media job (T-516, ADR-010 §2): it claims a job, hands the input
// file and `job.json` to the sandboxed runner as a directory under the shared jobs directory, and
// waits for `result.json`. Outputs become new assets of the source's unit (owner = who asked),
// naming their source and job, with the job's result, in one transaction. No result in time, or a
// failed result, puts the job back once; the second time it fails with its error.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ObjectStore } from '@lavin/files';
import type { ClientBase, Pool } from 'pg';
import { transaction } from '../../db.ts';
import { claimMediaJob, MAX_ATTEMPTS, retryOrFail, type MediaJobRow } from './media-jobs.ts';

export interface MediaRunDeps {
  pool: Pool;
  store: Pick<ObjectStore, 'get' | 'put'>;
  /** The directory shared with the runner (a tmpfs in production). */
  jobsDir: string;
  resultTimeoutMs: number;
  leaseMs?: number;
  pollMs?: number;
}

interface Output {
  file: string;
  bytes: number;
  duration: number | null;
  width: number | null;
  height: number | null;
}

type Result =
  { ok: true; input: Record<string, unknown>; outputs: Output[] } | { ok: false; error: string };

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForResult(
  dir: string,
  timeoutMs: number,
  pollMs: number,
): Promise<Result | null> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (existsSync(join(dir, 'result.json')))
      return JSON.parse(await readFile(join(dir, 'result.json'), 'utf8')) as Result;
    await delay(pollMs);
  }
  return null;
}

async function handOver(deps: MediaRunDeps, job: MediaJobRow, dir: string) {
  const { rows } = await deps.pool.query<{ object_key: string }>(
    'SELECT object_key FROM cntn.asset_version WHERE asset_id = $1 AND number = $2',
    [job.asset_id, job.asset_version],
  );
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'input'), await deps.store.get(String(rows[0]?.object_key)));
  const { ranges, crop_9_16: crop916, at } = job.params as Record<string, unknown>;
  await writeFile(join(dir, 'job.json'), JSON.stringify({ kind: job.kind, ranges, crop916, at }));
}

const OUTPUT = {
  webm: { kind: 'video', fileType: 'webm', mime: 'video/webm', label: 'قطعهٔ' },
  jpg: { kind: 'image', fileType: 'jpeg', mime: 'image/jpeg', label: 'فریم' },
} as const;

async function saveOutput(
  tx: ClientBase,
  job: MediaJobRow,
  input: { output: Output; key: string; index: number },
) {
  const { output, key, index } = input;
  const type = OUTPUT[output.file.endsWith('.jpg') ? 'jpg' : 'webm'];
  const { rows } = await tx.query<{ id: string; title: string }>(
    `INSERT INTO cntn.asset (tenant_id, business_unit_id, kind, title, owner_id, usage_rights, tags,
       derived_from, media_job_id)
     SELECT a.tenant_id, a.business_unit_id, $2, left(a.title || ' (' || $3 || ' ' || $4 || ')', 200),
            $5, a.usage_rights, a.tags, a.id, $6
       FROM cntn.asset a WHERE a.id = $1 RETURNING id, title`,
    [job.asset_id, type.kind, type.label, index + 1, job.created_by, job.id],
  );
  const asset = rows[0] as { id: string };
  await tx.query(
    `INSERT INTO cntn.asset_version (tenant_id, asset_id, number, object_key, file_name, file_type,
       media_type, size_bytes, width, height, scan_status, created_by)
     VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, 'not_scanned', $10)`,
    [
      job.tenant_id,
      asset.id,
      key,
      output.file.split('/').pop(),
      type.fileType,
      type.mime,
      output.bytes,
      output.width,
      output.height,
      job.created_by,
    ],
  );
  return {
    asset_id: asset.id,
    duration: output.duration,
    width: output.width,
    height: output.height,
  };
}

async function finish(
  deps: MediaRunDeps,
  job: MediaJobRow,
  input: { dir: string; result: Result & { ok: true } },
) {
  const keys: string[] = [];
  for (const output of input.result.outputs) {
    const key = `${job.tenant_id}/assets/${randomUUID()}`;
    const type = OUTPUT[output.file.endsWith('.jpg') ? 'jpg' : 'webm'];
    await deps.store.put(key, await readFile(join(input.dir, output.file)), type.mime);
    keys.push(key);
  }
  await transaction(deps.pool, async (tx) => {
    const outputs: Awaited<ReturnType<typeof saveOutput>>[] = [];
    for (const [index, output] of input.result.outputs.entries())
      outputs.push(await saveOutput(tx, job, { output, key: keys[index] as string, index }));
    await tx.query(
      `UPDATE cntn.media_job SET status = 'done', result = $2, lease_until = NULL, updated_at = now()
        WHERE id = $1`,
      [job.id, JSON.stringify({ input: input.result.input, outputs })],
    );
  });
}

/** One job, if any is due; false when the queue is empty. */
export async function runMediaJob(deps: MediaRunDeps) {
  const job = await claimMediaJob(deps.pool, deps.leaseMs ?? deps.resultTimeoutMs + 60_000);
  if (!job) return false;
  if (job.attempts > MAX_ATTEMPTS) {
    await retryOrFail(deps.pool, job, 'MEDIA_TIMEOUT');
    return true;
  }
  const dir = join(deps.jobsDir, `${job.id}-${job.attempts}`);
  try {
    await handOver(deps, job, dir);
    const result = await waitForResult(dir, deps.resultTimeoutMs, deps.pollMs ?? 500);
    if (!result) await retryOrFail(deps.pool, job, 'MEDIA_TIMEOUT');
    else if (!result.ok)
      await retryOrFail(deps.pool, job, result.error.split(':')[0] ?? 'MEDIA_FAILED');
    else await finish(deps, job, { dir, result });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return true;
}
