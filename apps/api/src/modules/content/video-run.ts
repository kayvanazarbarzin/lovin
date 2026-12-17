// The worker's side of a video project render (T-555, ADR-013 §2). Hand-over: each source asset
// version of the job's plan becomes a file `src-<n>` of the job directory, each text card a
// transparent PNG of the frame's size drawn by the cover renderer (T-519: satori + Vazirmatn, in
// this process, never in the sandbox), and job.json names the files with their timing for the
// sandboxed runner. A source deleted, expired or moved out of the unit since the job was queued
// fails it. Finish: the WebM becomes a new video asset of the project's unit (owner = who asked)
// whose provenance lists every source asset version (`cntn.asset_source`) and which keeps their
// usage rights and the earliest licence expiry, in one transaction with the job's result.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ObjectStore } from '@lavin/files';
import type { ClientBase, Pool } from 'pg';
import { transaction } from '../../db.ts';
import type { CoverOverlay } from './cover-guard.ts';
import type { MediaJobRow } from './media-jobs.ts';
import type { PlanLayer, PlanSource, RenderPlan } from './video-plan.ts';

export interface VideoRunDeps {
  pool: Pool;
  store: Pick<ObjectStore, 'get' | 'put'>;
  coverOverlay?: CoverOverlay | undefined;
}

interface RenderParams {
  title: string;
  plan: RenderPlan;
}

interface Output {
  file: string;
  bytes: number;
  duration: number | null;
  width: number | null;
  height: number | null;
}

const PREVIEW_LABEL = 'پیش‌نمایش';
const same = (a: PlanSource) => (b: PlanSource) =>
  a.asset_id === b.asset_id && a.version === b.version;
/** Writes each source as `src-<n>.<file type>`; returns the file name of a source. */
async function writeSources(deps: VideoRunDeps, job: MediaJobRow, dir: string) {
  const { plan } = job.params as unknown as RenderParams;
  const files: string[] = [];
  for (const [index, source] of plan.sources.entries()) {
    const { rows } = await deps.pool.query<{ object_key: string; file_type: string }>(
      `SELECT v.object_key, v.file_type FROM cntn.asset_version v
         JOIN cntn.asset a ON a.id = v.asset_id
        WHERE v.asset_id = $1 AND v.number = $2 AND a.tenant_id = $3 AND a.business_unit_id = $4
          AND a.deleted_at IS NULL AND coalesce(a.licence_expires_at > now(), true)`,
      [source.asset_id, source.version, job.tenant_id, job.business_unit_id],
    );
    if (!rows[0]) throw new Error('VIDEO_SOURCE_INVALID');
    const type = /^[a-z0-9]{1,5}$/.test(rows[0].file_type) ? rows[0].file_type : 'bin';
    files.push(`src-${index + 1}.${type}`);
    await writeFile(join(dir, files[index] as string), await deps.store.get(rows[0].object_key));
  }
  return (source: PlanSource) => files[plan.sources.findIndex(same(source))] as string;
}

/**
 * A text item as a transparent PNG of the frame, its text centred: a subtitle small in the bottom
 * band, a card large and ending above that band (a quarter of the height), so both can show.
 */
async function drawCard(deps: VideoRunDeps, plan: RenderPlan, layer: PlanLayer, path: string) {
  if (!deps.coverOverlay) throw new Error('MEDIA_COVER_UNAVAILABLE');
  const { width, height } = plan;
  const card = layer.text as NonNullable<PlanLayer['text']>;
  const subtitle = card.role === 'subtitle';
  const side = Math.round(width * (subtitle ? 0.06 : 0.08));
  const top = Math.round(height * 0.1);
  const bottom = Math.round(height * (subtitle ? 0.04 : 0.25));
  const drawn = await deps.coverOverlay({
    size: { name: 'card', width, height, safe_area: { top, bottom, start: side, end: side } },
    layout: {
      text_color: card.color,
      accent: card.color,
      font_size: Math.round(Math.min(width, height) / (subtitle ? 26 : 14)),
      align: 'center',
    },
    layers: [{ text: card.text, role: subtitle ? 'subtitle' : 'title', backdrop: subtitle }],
    logo: false,
  });
  await writeFile(path, drawn.png);
}

export async function videoHandOver(deps: VideoRunDeps, job: MediaJobRow, jobDir: string) {
  const { plan } = job.params as unknown as RenderParams;
  await mkdir(jobDir, { recursive: true });
  const sourceFile = await writeSources(deps, job, jobDir);
  const layers = [];
  for (const [index, layer] of plan.layers.entries()) {
    const file = layer.source ? sourceFile(layer.source) : `card-${index + 1}.png`;
    if (!layer.source) await drawCard(deps, plan, layer, join(jobDir, file));
    const { start, length, crossfade } = layer;
    layers.push({ file, still: layer.type !== 'clip', start, in: layer.in, length, crossfade });
  }
  const audio = plan.audio.map(({ source, ...sound }) => ({
    file: sourceFile(source),
    ...sound,
  }));
  const spec = { kind: 'compose', width: plan.width, height: plan.height, duration: plan.duration };
  await writeFile(join(jobDir, 'job.json'), JSON.stringify({ ...spec, layers, audio }));
}

async function saveVideo(tx: ClientBase, job: MediaJobRow, input: { output: Output; key: string }) {
  const { title, plan } = job.params as unknown as RenderParams;
  const name = job.kind === 'preview' ? `${title} (${PREVIEW_LABEL})` : title;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO cntn.asset (tenant_id, business_unit_id, kind, title, owner_id, media_job_id,
       usage_rights, licence_expires_at)
     SELECT $1, $2, 'video', left($3, 200), $4, $5,
            left(coalesce(string_agg(DISTINCT nullif(a.usage_rights, ''), E'\n'), ''), 2000),
            min(a.licence_expires_at)
       FROM cntn.asset a WHERE a.id = ANY ($6::uuid[]) RETURNING id`,
    [
      job.tenant_id,
      job.business_unit_id,
      name,
      job.created_by,
      job.id,
      plan.sources.map((s) => s.asset_id),
    ],
  );
  const assetId = (rows[0] as { id: string }).id;
  const { output } = input;
  await tx.query(
    `INSERT INTO cntn.asset_version (tenant_id, asset_id, number, object_key, file_name, file_type,
       media_type, size_bytes, width, height, scan_status, created_by)
     VALUES ($1, $2, 1, $3, 'video.webm', 'webm', 'video/webm', $4, $5, $6, 'not_scanned', $7)`,
    [job.tenant_id, assetId, input.key, output.bytes, output.width, output.height, job.created_by],
  );
  return {
    asset_id: assetId,
    duration: output.duration,
    width: output.width,
    height: output.height,
  };
}

export async function finishVideo(
  deps: VideoRunDeps,
  job: MediaJobRow,
  input: { dir: string; result: { outputs: Output[] } },
) {
  const output = input.result.outputs[0];
  if (!output) throw new Error('MEDIA_FAILED');
  const key = `${job.tenant_id}/assets/${randomUUID()}`;
  await deps.store.put(key, await readFile(join(input.dir, output.file)), 'video/webm');
  const { sources } = (job.params as unknown as RenderParams).plan;
  await transaction(deps.pool, async (tx) => {
    const saved = await saveVideo(tx, job, { output, key });
    await tx.query(
      `INSERT INTO cntn.asset_source (tenant_id, asset_id, source_asset_id, source_version)
       SELECT $1, $2, s.asset_id, s.version FROM unnest($3::uuid[], $4::int[]) AS s(asset_id, version)`,
      [
        job.tenant_id,
        saved.asset_id,
        sources.map((s) => s.asset_id),
        sources.map((s) => s.version),
      ],
    );
    await tx.query(
      `UPDATE cntn.media_job SET status = 'done', result = $2, lease_until = NULL, updated_at = now()
        WHERE id = $1`,
      [job.id, JSON.stringify({ outputs: [saved], sources })],
    );
  });
}
