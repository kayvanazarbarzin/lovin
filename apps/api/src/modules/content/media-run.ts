// The Lavin worker's side of a media job (T-516, ADR-010 §2): it claims a job, hands the input
// file and `job.json` to the sandboxed runner as a directory under the shared jobs directory, and
// waits for `result.json`. Outputs become new assets of the source's unit (owner = who asked),
// naming their source and job, with the job's result, in one transaction. No result in time, or a
// failed result, puts the job back once; the second time it fails with its error. A cover (T-519)
// first gets its text overlays from the injected renderer, which also says where the text landed
// for the logo-safe-area check; the job's result carries all of its brand guard checks. Transcript
// jobs (T-518): a burn-in first gets its subtitle bands; speech to text ends in a transcript. An
// error while handing over or storing is retried or failed the same way.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ObjectStore } from '@lavin/files';
import type { ClientBase, Pool } from 'pg';
import { transaction } from '../../db.ts';
import { logoCheck, mergeChecks, type CoverCheck, type Rect } from './cover-guard.ts';
import { claimMediaJob, MAX_ATTEMPTS, retryOrFail, type MediaJobRow } from './media-jobs.ts';
import { burnInHandOver, finishTranscript, type TranscriptRunDeps } from './transcript-run.ts';

export interface CoverSizeParams {
  name: string;
  width: number;
  height: number;
  safe_area: { top: number; bottom: number; start: number; end: number };
}

export interface CoverOverlayInput {
  size: CoverSizeParams;
  layout: { text_color: string; accent: string; font_size: number; align: 'start' | 'center' };
  layers: { text: string; role: 'title' | 'subtitle'; color?: string }[];
  logo: boolean;
}

/** Draws one size's text as a transparent PNG; `boxes` are where the text landed. */
export type CoverOverlay = (input: CoverOverlayInput) => Promise<{ png: Buffer; boxes: Rect[] }>;

export interface MediaRunDeps extends TranscriptRunDeps {
  pool: Pool;
  store: Pick<ObjectStore, 'get' | 'put'>;
  /** The directory shared with the runner (a tmpfs in production). */
  jobsDir: string;
  resultTimeoutMs: number;
  leaseMs?: number;
  pollMs?: number;
  /** The text overlay renderer of covers (satori in the worker); covers fail without it. */
  coverOverlay?: CoverOverlay | undefined;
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

/** Writes each size's overlay and the cover's job.json; returns the logo checks. */
async function coverHandOver(deps: MediaRunDeps, job: MediaJobRow, dir: string) {
  if (!deps.coverOverlay) throw new Error('MEDIA_COVER_UNAVAILABLE');
  const params = job.params as unknown as Omit<CoverOverlayInput, 'size'> & {
    sizes: CoverSizeParams[];
    frame_at: number | null;
  };
  const checks: CoverCheck[] = [];
  const sizes = [];
  for (const size of params.sizes) {
    const drawn = await deps.coverOverlay({ ...params, size });
    await writeFile(join(dir, `overlay-${size.name}.png`), drawn.png);
    checks.push(
      logoCheck({ logo: params.logo, boxes: drawn.boxes, width: size.width, size: size.name }),
    );
    sizes.push({
      name: size.name,
      width: size.width,
      height: size.height,
      overlay: `overlay-${size.name}.png`,
    });
  }
  await writeFile(
    join(dir, 'job.json'),
    JSON.stringify({ kind: 'cover', frame: params.frame_at, sizes }),
  );
  return checks;
}

async function handOver(deps: MediaRunDeps, job: MediaJobRow, dir: string): Promise<CoverCheck[]> {
  if (job.kind === 'transcript' && !deps.gateway) throw new Error('STT_NOT_CONFIGURED');
  const { rows } = await deps.pool.query<{ object_key: string }>(
    'SELECT object_key FROM cntn.asset_version WHERE asset_id = $1 AND number = $2',
    [job.asset_id, job.asset_version],
  );
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'input'), await deps.store.get(String(rows[0]?.object_key)));
  if (job.kind === 'cover') return coverHandOver(deps, job, dir);
  if (job.kind === 'burn_in') {
    await burnInHandOver(deps, job, dir);
    return [];
  }
  const { ranges, crop_9_16: crop916, at } = job.params as Record<string, unknown>;
  await writeFile(join(dir, 'job.json'), JSON.stringify({ kind: job.kind, ranges, crop916, at }));
  return [];
}

const OUTPUT = {
  webm: { kind: 'video', fileType: 'webm', mime: 'video/webm', label: 'قطعهٔ' },
  jpg: { kind: 'image', fileType: 'jpeg', mime: 'image/jpeg', label: 'فریم' },
  png: { kind: 'image', fileType: 'png', mime: 'image/png', label: 'کاور' },
} as const;
const labelOf = (job: MediaJobRow, label: string) =>
  job.kind === 'burn_in' ? 'زیرنویس‌دار' : label;
const typeOf = (file: string) =>
  OUTPUT[file.endsWith('.jpg') ? 'jpg' : file.endsWith('.png') ? 'png' : 'webm'];

async function saveOutput(
  tx: ClientBase,
  job: MediaJobRow,
  input: { output: Output; key: string; index: number },
) {
  const { output, key, index } = input;
  const type = typeOf(output.file);
  const { rows } = await tx.query<{ id: string; title: string }>(
    `INSERT INTO cntn.asset (tenant_id, business_unit_id, kind, title, owner_id, usage_rights, tags,
       derived_from, media_job_id)
     SELECT a.tenant_id, a.business_unit_id, $2, left(a.title || ' (' || $3 || ' ' || $4 || ')', 200),
            $5, a.usage_rights, a.tags, a.id, $6
       FROM cntn.asset a WHERE a.id = $1 RETURNING id, title`,
    [job.asset_id, type.kind, labelOf(job, type.label), index + 1, job.created_by, job.id],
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
  input: { dir: string; result: Result & { ok: true }; checks: CoverCheck[] },
) {
  const keys: string[] = [];
  for (const output of input.result.outputs) {
    const key = `${job.tenant_id}/assets/${randomUUID()}`;
    const type = typeOf(output.file);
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
      [
        job.id,
        JSON.stringify({ input: input.result.input, outputs, ...checksOf(job, input.checks) }),
      ],
    );
  });
}

/** A cover's brand guard checks: those made when asked plus the logo checks of every size. */
function checksOf(job: MediaJobRow, logo: CoverCheck[]) {
  if (job.kind !== 'cover') return {};
  const asked = (job.params['checks'] as CoverCheck[] | undefined) ?? [];
  const checks = mergeChecks([...asked, ...logo]);
  const status = checks.some((check) => check.status === 'fail')
    ? 'fail'
    : checks.some((check) => check.status === 'warn')
      ? 'warn'
      : 'pass';
  return { checks, brandguard: status };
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
    const checks = await handOver(deps, job, dir);
    const result = await waitForResult(dir, deps.resultTimeoutMs, deps.pollMs ?? 500);
    if (!result) await retryOrFail(deps.pool, job, 'MEDIA_TIMEOUT');
    else if (!result.ok)
      await retryOrFail(deps.pool, job, result.error.split(':')[0] ?? 'MEDIA_FAILED');
    else if (job.kind !== 'transcript') await finish(deps, job, { dir, result, checks });
    else {
      const error = await finishTranscript(deps, job, { dir, result });
      if (error) await retryOrFail(deps.pool, job, error);
    }
  } catch (error) {
    // A coded refusal (no renderer, no gateway…) fails at once instead of when the lease ends;
    // anything else is retried or failed too, and still thrown so the worker logs it.
    const coded = error instanceof Error && /^[A-Z][A-Z_]+$/.test(error.message);
    await retryOrFail(deps.pool, job, coded ? error.message : 'MEDIA_FAILED');
    if (!coded) throw error;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return true;
}
