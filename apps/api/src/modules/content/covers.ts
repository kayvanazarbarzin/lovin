// Covers and thumbnails (T-519, CNT-012; behind `feature.content.media`): `POST /content/covers`
// asks for a cover made of a template's look (colours, font size, alignment), up to four text
// layers and a background — an image of the library, or the frame at `frame_at` of a video — at the
// requested sizes (the channel formats' story, post and carousel, plus a 1280×720 thumbnail). The
// brand guard's palette and font checks run now and travel with the job; the worker draws the text
// as transparent overlays, adds the logo-safe-area check, and the sandboxed media worker composes
// each size (media job kind `cover`; outputs are new image assets). Images are made from the brand's
// own material only — no image-generation model (owner default).
import { readChannelFormats, imageHeight } from '@lavin/settings';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { approvedCore } from './ai-copy.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import { ASSET_UPLOAD, findAsset, type Actor, type AssetRow } from './assets.ts';
import { fontCheck, paletteCheck } from './cover-guard.ts';
import { JOB_COLUMNS, MEDIA_FEATURE, type MediaJobRow } from './media-jobs.ts';
import { findTemplate, TEMPLATE_VIEW, type TemplateRow } from './templates.ts';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/u);
export const coverCreate = z.strictObject({
  template_id: z.guid(),
  background_asset_id: z.guid(),
  frame_at: z.number().min(0).max(36_000).optional(),
  layers: z
    .array(
      z.strictObject({
        text: z.string().trim().min(1).max(300),
        role: z.enum(['title', 'subtitle']),
        color: hex.optional(),
        font: z.string().trim().min(1).max(60).optional(),
      }),
    )
    .min(1)
    .max(4),
  logo: z.boolean().default(false),
  sizes: z
    .array(z.enum(['story', 'post', 'carousel', 'thumbnail']))
    .min(1)
    .max(4),
});
type CoverInput = z.infer<typeof coverCreate>;

const THUMBNAIL = {
  width: 1280,
  height: 720,
  safe_area: { top: 64, bottom: 64, start: 64, end: 64 },
};

async function sizesOf(db: ClientBase, tenantId: string, names: CoverInput['sizes']) {
  const formats = await readChannelFormats(db, tenantId);
  return [...new Set(names)].map((name) => {
    if (name === 'thumbnail') return { name, ...THUMBNAIL };
    const format = formats[name];
    return { name, width: format.width, height: imageHeight(format), safe_area: format.safe_area };
  });
}

async function checksOf(db: ClientBase, template: TemplateRow, input: CoverInput) {
  const core = await approvedCore(db, template.brand_id);
  const palette = core ? core.sections.colours.map((colour) => colour.hex) : null;
  const own = input.layers.flatMap((layer) => (layer.color ? [layer.color] : []));
  const colours = [template.layout.text_color, template.layout.accent, ...own];
  return [
    paletteCheck(colours, palette),
    fontCheck(input.layers.map((layer) => layer.font ?? 'Vazirmatn')),
  ];
}

async function createCover(tx: ClientBase, actor: Actor, input: CoverInput) {
  const template = await findTemplate(tx, actor.access, {
    id: input.template_id,
    permission: TEMPLATE_VIEW,
  });
  const background = await findAsset(tx, actor.access, {
    id: input.background_asset_id,
    permission: ASSET_UPLOAD,
  });
  if (!template || !background) return 'missing' as const;
  if (!['image', 'video'].includes(background.kind)) return 'COVER_BACKGROUND_NOT_IMAGE' as const;
  if (background.business_unit_id !== template.business_unit_id) return 'COVER_OTHER_UNIT' as const;
  const checks = await checksOf(tx, template, input);
  const params = {
    frame_at: background.kind === 'video' ? (input.frame_at ?? 0) : null,
    sizes: await sizesOf(tx, actor.access.tenantId, input.sizes),
    layout: template.layout,
    layers: input.layers,
    logo: input.logo,
    checks,
  };
  return insertCover(tx, actor, { background, params });
}

async function insertCover(
  tx: ClientBase,
  actor: Actor,
  input: { background: AssetRow; params: Record<string, unknown> },
) {
  const { background } = input;
  const { rows } = await tx.query<MediaJobRow>(
    `INSERT INTO cntn.media_job AS j (tenant_id, business_unit_id, asset_id, asset_version, kind,
       params, created_by) VALUES ($1, $2, $3, $4, 'cover', $5, $6) RETURNING ${JOB_COLUMNS}`,
    [
      actor.access.tenantId,
      background.business_unit_id,
      background.id,
      background.current_version,
      JSON.stringify(input.params),
      actor.actorId,
    ],
  );
  return rows[0] as MediaJobRow;
}

const REFUSALS = { COVER_BACKGROUND_NOT_IMAGE: 422, COVER_OTHER_UNIT: 422 } as const;

export function coverRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: ASSET_UPLOAD, feature: MEDIA_FEATURE } as const;
    const response = z.object({
      id: z.guid(),
      status: z.string(),
      params: z.record(z.string(), z.unknown()),
    });
    const schema = { tags: ['content'], body: coverCreate, response: { 202: response } };
    app.post('/content/covers', { config, schema }, async (request, reply) => {
      const actor = assetActor(request);
      const outcome =
        actor && (await transaction(options.pool, (tx) => createCover(tx, actor, request.body)));
      if (!outcome || outcome === 'missing')
        return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
      if (typeof outcome === 'string')
        return sendProblem(request, reply, { status: REFUSALS[outcome], code: outcome });
      return reply
        .code(202)
        .send({ id: outcome.id, status: outcome.status, params: outcome.params });
    });
  };
}
