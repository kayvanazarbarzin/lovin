// The render job the worker runs (T-317, PRD §7.2: never inside an HTTP request). It claims one
// queued render, rebuilds what to draw from the exact draft and template versions, hands it to the
// injected renderer (satori/resvg in apps/worker), stores the files and finishes the row. A failure
// re-queues the job up to MAX_ATTEMPTS, then fails it as RENDER_FAILED; the error is rethrown so
// the worker loop reports it and backs off.
import type { ObjectStore } from '@lavin/files';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import type { DraftBody } from './draft-body.ts';
import { pagesOf, type ContentRenderer, type RenderJob } from './render-pages.ts';
import {
  claimRender,
  finishRender,
  type Finish,
  type RenderFile,
  type RenderRow,
} from './renders.ts';
import type { TemplateLayout } from './template-schema.ts';

export interface RenderJobDeps {
  pool: Pool;
  tenantId: string;
  store: Pick<ObjectStore, 'put'>;
  render: ContentRenderer;
}

const MAX_ATTEMPTS = 3;
const EXTENSION = { 'image/png': 'png', 'text/html': 'html' } as const;

async function jobOf(pool: Pool, render: RenderRow): Promise<RenderJob> {
  const { rows } = await pool.query<{ title: string; body: DraftBody; layout: TemplateLayout }>(
    `SELECT d.title, v.body, t.layout FROM cntn.draft d
       JOIN cntn.draft_version v ON v.draft_id = d.id AND v.number = $2
       JOIN cntn.template_version t ON t.template_id = $3 AND t.number = $4
      WHERE d.id = $1`,
    [render.draft_id, render.version_number, render.template_id, render.template_version],
  );
  const row = rows[0];
  if (!row) throw new Error(`render ${render.id}: draft or template version missing`);
  const pages = pagesOf(render.kind, row.body.blocks);
  return {
    kind: render.kind,
    title: row.title,
    layout: row.layout,
    pages,
    canvas: render.format,
  } as RenderJob;
}

async function produce(deps: RenderJobDeps, render: RenderRow): Promise<Finish> {
  const outcome = await deps.render(await jobOf(deps.pool, render));
  if (!outcome.ok) return { status: 'failed', error: outcome.code };
  const files: RenderFile[] = [];
  for (const [index, file] of outcome.value.entries()) {
    const number = index + 1;
    const objectKey = `${render.tenant_id}/renders/${render.id}/${number}.${EXTENSION[file.media_type]}`;
    await deps.store.put(objectKey, file.body, file.media_type);
    const { media_type, width, height } = file;
    files.push({
      number,
      object_key: objectKey,
      media_type,
      width,
      height,
      size: file.body.length,
    });
  }
  return { status: 'done', files };
}

/** One job; resolves true when one was processed (more may be waiting). */
export async function renderPendingContent(deps: RenderJobDeps): Promise<boolean> {
  const render = await claimRender(deps.pool, deps.tenantId);
  if (!render) return false;
  let finish: Finish;
  try {
    finish = await produce(deps, render);
  } catch (error) {
    const retry = render.attempts < MAX_ATTEMPTS;
    const failed: Finish = retry
      ? { status: 'queued' }
      : { status: 'failed', error: 'RENDER_FAILED' };
    await transaction(deps.pool, (tx) => finishRender(tx, render, failed));
    throw error;
  }
  await transaction(deps.pool, (tx) => finishRender(tx, render, finish));
  return true;
}
