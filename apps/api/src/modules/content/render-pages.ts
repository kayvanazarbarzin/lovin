// What a render draws (T-317): the draft's text blocks (images are not drawn yet), one page for a
// story, post, email or landing, one slide per heading for a carousel; plus the channel format the
// render uses and the checks the API makes before queueing (the safe-area fit needs the font
// layout, so the worker checks it).
import { imageHeight, type ChannelFormats } from '@lavin/settings';
import type { Block } from './draft-body.ts';
import type { TemplateKind, TemplateLayout } from './template-schema.ts';

export type RenderBlock = { type: Exclude<Block['type'], 'image'> } & Pick<Block, 'dir' | 'text'>;
export type SafeArea = ChannelFormats['story']['safe_area'];
export interface ImageCanvas {
  width: number;
  height: number;
  safe_area: SafeArea;
}
export type ImageKind = 'story' | 'post' | 'carousel';
export type PageKind = 'email' | 'landing';

const isPage = (kind: TemplateKind): kind is PageKind => kind === 'email' || kind === 'landing';

interface JobBase {
  title: string;
  layout: TemplateLayout;
  pages: RenderBlock[][];
}
export interface ImageJob extends JobBase {
  kind: ImageKind;
  canvas: ImageCanvas;
}
export interface PageJob extends JobBase {
  kind: PageKind;
  canvas: { width: number };
}
/** One render as the worker's renderer receives it. */
export type RenderJob = ImageJob | PageJob;
export const isPageJob = (job: RenderJob): job is PageJob => isPage(job.kind);

export type RenderRefusal = 'TEXT_OUTSIDE_SAFE_AREA';
export interface RenderedFile {
  body: Buffer;
  media_type: 'image/png' | 'text/html';
  width: number | null;
  height: number | null;
}
export type RenderOutcome<T> = { ok: true; value: T } | { ok: false; code: RenderRefusal };
export type ContentRenderer = (job: RenderJob) => Promise<RenderOutcome<RenderedFile[]>>;

/** The canvas stored on the render: pixel size + safe area for images, width for pages. */
export function canvasOf(kind: TemplateKind, formats: ChannelFormats) {
  if (isPage(kind)) return { width: formats[kind].width };
  const format = formats[kind];
  return { width: format.width, height: imageHeight(format), safe_area: format.safe_area };
}

/** Text blocks only; a carousel starts a new slide at every heading. */
export function pagesOf(kind: TemplateKind, blocks: Block[]): RenderBlock[][] {
  const texts: RenderBlock[] = [];
  for (const block of blocks)
    if (block.type !== 'image' && block.text.trim() !== '')
      texts.push({ type: block.type, dir: block.dir, text: block.text });
  if (kind !== 'carousel') return texts.length > 0 ? [texts] : [];
  const slides: RenderBlock[][] = [];
  for (const block of texts) {
    const last = slides.at(-1);
    if (!last || block.type === 'heading') slides.push([block]);
    else last.push(block);
  }
  return slides;
}

const length = (page: RenderBlock[]) =>
  page.reduce((total, block) => total + [...block.text].length, 0);

export type TextProblem = 'NOTHING_TO_RENDER' | 'TOO_MANY_SLIDES' | 'TEXT_TOO_LONG';

/** Why the draft's text cannot go into this format, checked before a render is queued. */
export function textProblem(
  kind: TemplateKind,
  pages: RenderBlock[][],
  formats: ChannelFormats,
): TextProblem | null {
  if (pages.length === 0) return 'NOTHING_TO_RENDER';
  if (kind === 'carousel' && pages.length > formats.carousel.max_slides) return 'TOO_MANY_SLIDES';
  const max = formats[kind].max_text;
  return pages.some((page) => length(page) > max) ? 'TEXT_TOO_LONG' : null;
}
