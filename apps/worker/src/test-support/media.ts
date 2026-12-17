// Test support for the media job tests (not exported): a video asset, a brand with an approved
// palette and its cover template, and a sample video made by the sandboxed runner image's FFmpeg.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ObjectStore } from '@lavin/files';
import type pg from 'pg';
import type { StartedTestContainer } from 'testcontainers';

export interface AssetFile {
  body?: Buffer;
  size?: number;
  fileType: string;
  media: string;
  /** The asset's kind; a video unless given. */
  kind?: 'video' | 'audio' | 'image';
}

/** An asset (a video unless `file.kind`) whose version 1 is `body` (in S3 unless `size` fakes a size). */
export async function seedAsset(
  deps: { pool: pg.Pool; store: ObjectStore },
  owner: { tenant: string; unit: string; owner: string; title: string },
  file: AssetFile,
) {
  const { rows } = await deps.pool.query<{ id: string }>(
    `INSERT INTO cntn.asset (tenant_id, business_unit_id, kind, title, owner_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [owner.tenant, owner.unit, file.kind ?? 'video', owner.title, owner.owner],
  );
  const id = String(rows[0]?.id);
  const key = `${owner.tenant}/assets/${randomUUID()}`;
  if (file.body) await deps.store.put(key, file.body, file.media);
  const name = `${owner.title}.${file.fileType}`;
  const size = file.size ?? file.body?.length ?? 1;
  await deps.pool.query(
    `INSERT INTO cntn.asset_version (tenant_id, asset_id, number, object_key, file_name, file_type,
       media_type, size_bytes, scan_status, created_by)
     VALUES ($1, $2, 1, $3, $4, $5, $6, $7, 'clean', $8)`,
    [owner.tenant, id, key, name, file.fileType, file.media, size, owner.owner],
  );
  return id;
}

export interface BrandSeed {
  tenant: string;
  unit: string;
  writer: string;
  approver: string;
}

/** A brand whose approved core allows white and orange; returns its post template (white on orange). */
export async function seedCoverBrand(pool: pg.Pool, seed: BrandSeed): Promise<string> {
  const id = async (sql: string, values: unknown[]) =>
    String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);
  const brand = await id(
    'INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
    [seed.tenant, seed.unit, 'برند'],
  );
  const colours = [
    { hex: '#FFFFFF', name: 'سفید' },
    { hex: '#F97316', name: 'نارنجی' },
  ];
  await pool.query(
    `INSERT INTO cntn.brand_core_version (tenant_id, business_unit_id, brand_id, number, sections,
       status, created_by, approved_by, approved_at)
     VALUES ($1, $2, $3, 1, $4, 'approved', $5, $6, now())`,
    [seed.tenant, seed.unit, brand, { colours, logo_asset_id: null }, seed.writer, seed.approver],
  );
  const template = await id(
    `INSERT INTO cntn.template (tenant_id, business_unit_id, brand_id, kind, name)
     VALUES ($1, $2, $3, 'post', 'کاور') RETURNING id`,
    [seed.tenant, seed.unit, brand],
  );
  const layout = { background: '#F97316', text_color: '#ffffff', accent: '#f97316' };
  await pool.query(
    `INSERT INTO cntn.template_version (template_id, number, tenant_id, layout, created_by)
     VALUES ($1, 1, $2, $3, $4)`,
    [template, seed.tenant, { ...layout, font_size: 48, align: 'start' }, seed.writer],
  );
  return template;
}

const SAMPLE = [
  ['-f', 'lavfi', '-i', 'testsrc=duration=60:size=640x360:rate=25'],
  ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=60'],
  ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus'],
].flat();

/** A 60 s 640×360 test video with a tone, made by the runner image's FFmpeg. */
export async function sampleVideo(runner: StartedTestContainer, jobsDir: string) {
  const command = ['ffmpeg', '-hide_banner', '-loglevel', 'error', ...SAMPLE, '-shortest', '-y'];
  const made = await runner.exec([...command, '/jobs/sample.webm']);
  if (made.exitCode !== 0) throw new Error(`sample video: ${made.output}`);
  return readFileSync(join(jobsDir, 'sample.webm'));
}
