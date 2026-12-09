// Story, post and carousel images (T-317): satori lays the draft's blocks out inside the channel's
// safe area with Vazirmatn, resvg turns the SVG into a PNG. satori reports every node's box, so a
// text that does not fit the safe area is refused instead of being cut off in the image. Each line
// is its own node: satori widens the spaces of a right-to-left line that ends in "\n".
import { readFile } from 'node:fs/promises';
import type { ImageCanvas, RenderBlock, RenderOutcome, TemplateLayout } from '@lavin/api';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import { directionOf } from './content-text.ts';

const fontFile = new URL('../../../packages/ui/src/fonts/Vazirmatn-Regular.ttf', import.meta.url);
let font: Promise<Buffer> | null = null;
const fontData = () => (font ??= readFile(fontFile));

interface Node {
  type: 'div';
  key?: string;
  props: { style: Record<string, unknown>; children?: Node | Node[] | string };
}

const SCALE = { heading: 1.6, paragraph: 1, list: 1, quote: 1.1, cta: 1 } as const;

function blockStyle(block: RenderBlock, layout: TemplateLayout, direction: 'rtl' | 'ltr') {
  const cta = block.type === 'cta';
  const edge = direction === 'rtl' ? 'borderRight' : 'borderLeft';
  return {
    display: 'flex',
    flexDirection: 'column',
    alignSelf: cta ? 'center' : 'stretch',
    fontSize: Math.round(layout.font_size * SCALE[block.type]),
    lineHeight: 1.6,
    color: cta ? layout.background : layout.text_color,
    ...(cta
      ? { backgroundColor: layout.accent, padding: '0.4em 1.2em', borderRadius: '0.6em' }
      : {}),
    ...(block.type === 'quote'
      ? { [edge]: `0.25em solid ${layout.accent}`, padding: '0 0.8em' }
      : {}),
  };
}

function blockNode(block: RenderBlock, layout: TemplateLayout, index: number): Node {
  const direction = directionOf(block);
  const textAlign = layout.align === 'center' ? 'center' : direction === 'rtl' ? 'right' : 'left';
  const lines = block.text.split('\n').map((line): Node => {
    const text = block.type === 'list' && line.trim() !== '' ? `• ${line}` : line;
    const style = { display: 'flex', direction, textAlign, whiteSpace: 'pre-wrap' };
    return { type: 'div', props: { style, children: text === '' ? ' ' : text } };
  });
  return {
    type: 'div',
    key: `block-${index}`,
    props: { style: blockStyle(block, layout, direction), children: lines },
  };
}

function canvasNode(canvas: ImageCanvas, layout: TemplateLayout, blocks: RenderBlock[]): Node {
  const safe = canvas.safe_area;
  const area: Node = {
    type: 'div',
    props: {
      style: {
        ...{ position: 'absolute', top: safe.top, bottom: safe.bottom },
        ...{ right: safe.start, left: safe.end, display: 'flex', flexDirection: 'column' },
        ...{ justifyContent: 'center', gap: Math.round(layout.font_size * 0.8) },
      },
      children: blocks.map((block, index) => blockNode(block, layout, index)),
    },
  };
  const { width, height } = canvas;
  const style = { display: 'flex', width, height, backgroundColor: layout.background };
  return { type: 'div', props: { style: { ...style, fontFamily: 'Vazirmatn' }, children: area } };
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

function inside(box: Box, canvas: ImageCanvas) {
  const { safe_area: safe, width, height } = canvas;
  const slack = 0.5;
  return (
    box.top >= safe.top - slack &&
    box.top + box.height <= height - safe.bottom + slack &&
    box.left >= safe.end - slack &&
    box.left + box.width <= width - safe.start + slack
  );
}

/** One PNG of `blocks` on `canvas`, or the refusal when a block leaves the safe area. */
export async function renderImage(
  canvas: ImageCanvas,
  layout: TemplateLayout,
  blocks: RenderBlock[],
): Promise<RenderOutcome<Buffer>> {
  const boxes: Box[] = [];
  const svg = await satori(canvasNode(canvas, layout, blocks) as never, {
    width: canvas.width,
    height: canvas.height,
    fonts: [{ name: 'Vazirmatn', data: await fontData(), weight: 400, style: 'normal' }],
    onNodeDetected: (node) => {
      if (typeof node.key === 'string' && node.key.startsWith('block-')) boxes.push(node);
    },
  });
  if (!boxes.every((box) => inside(box, canvas)))
    return { ok: false, code: 'TEXT_OUTSIDE_SAFE_AREA' };
  return { ok: true, value: new Resvg(svg, { fitTo: { mode: 'original' } }).render().asPng() };
}
