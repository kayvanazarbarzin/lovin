// The worker's content renderer (T-317): PNG images for story, post and carousel (one per slide),
// a standalone HTML page for email and landing. Pages use inline styles only (email clients drop
// <style> and remote fonts), each block with its own `dir`, and no script or remote resource. The
// loop takes queued renders one by one; it runs only with object storage.
import {
  isPageJob,
  renderPendingContent,
  type ContentRenderer,
  type RenderBlock,
  type RenderedFile,
  type RenderJobDeps,
  type TemplateLayout,
} from '@lavin/api';
import type { Running } from '@lavin/events';
import { readWorkerConcurrency } from '@lavin/settings';
import { renderImage } from './content-image.ts';
import { directionOf, escapeHtml } from './content-text.ts';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const RENDER_IDLE_MS = 2_000;

const TAGS = { heading: 'h1', paragraph: 'p', list: 'ul', quote: 'blockquote', cta: 'p' } as const;

function blockHtml(block: RenderBlock, layout: TemplateLayout) {
  const dir = directionOf(block);
  const align = layout.align === 'center' ? 'center' : dir === 'rtl' ? 'right' : 'left';
  const lines = block.text.split('\n').map(escapeHtml);
  const inner =
    block.type === 'list'
      ? lines
          .filter((line) => line.trim() !== '')
          .map((line) => `<li>${line}</li>`)
          .join('')
      : lines.join('<br>');
  const cta =
    block.type === 'cta'
      ? `;display:inline-block;padding:0.5em 1.4em;border-radius:0.5em;background:${layout.accent};color:${layout.background}`
      : '';
  const style = `margin:0 0 1em;text-align:${align}${cta}`;
  const tag = TAGS[block.type];
  const body = `<${tag} dir="${dir}" style="${style}">${inner}</${tag}>`;
  return block.type === 'cta' ? `<div style="text-align:${align}">${body}</div>` : body;
}

function pageHtml(input: {
  title: string;
  width: number;
  layout: TemplateLayout;
  blocks: RenderBlock[];
}) {
  const { layout } = input;
  const body = `background:${layout.background};color:${layout.text_color};margin:0;font-family:Vazirmatn,Tahoma,sans-serif;font-size:${layout.font_size}px;line-height:1.8`;
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(input.title)}</title></head>
<body style="${body}"><main style="max-width:${input.width}px;margin:0 auto;padding:24px">
${input.blocks.map((block) => blockHtml(block, layout)).join('\n')}
</main></body></html>
`;
}

export const renderContent: ContentRenderer = async (job) => {
  if (isPageJob(job)) {
    const html = pageHtml({ ...job, width: job.canvas.width, blocks: job.pages.flat() });
    const file = { body: Buffer.from(html), media_type: 'text/html' as const };
    return { ok: true, value: [{ ...file, width: null, height: null }] };
  }
  const files: RenderedFile[] = [];
  for (const page of job.pages) {
    const image = await renderImage(job.canvas, job.layout, page);
    if (!image.ok) return image;
    const { width, height } = job.canvas;
    files.push({ body: image.value, media_type: 'image/png', width, height });
  }
  return { ok: true, value: files };
};

export function contentRenders(
  deps: Omit<RenderJobDeps, 'render'> | null,
  health: Health,
): Running | null {
  if (!deps) return null;
  return startLoop({
    step: () => renderPendingContent({ ...deps, render: renderContent }),
    parallel: async () => (await readWorkerConcurrency(deps.pool)).render,
    idleMs: RENDER_IDLE_MS,
    report: health.reporter('content-render'),
  });
}
