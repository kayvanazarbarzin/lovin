// Cover text overlays (T-519): satori lays a cover's text layers out in Vazirmatn on a transparent
// canvas of the size — inside its safe area, at the bottom, title larger than subtitle, in the
// template's colours (or a layer's own), centred layers as wide as their text, a layer with a
// backdrop on a translucent dark box (T-557) — and resvg turns it into a PNG. satori reports where
// each layer landed, so the API's logo-safe-area check sees the real text boxes. The sandboxed media
// worker lays the PNG over the background; this process never decodes the untrusted image.
import { readFile } from 'node:fs/promises';
import type { CoverOverlay, CoverOverlayInput } from '@lavin/api';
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

const BACKDROP = { backgroundColor: 'rgba(0,0,0,0.6)', padding: '0.1em 0.5em', borderRadius: 12 };

function layerNode(input: CoverOverlayInput, index: number): Node {
  const layer = input.layers[index] as CoverOverlayInput['layers'][number];
  const direction = directionOf({ dir: 'auto', text: layer.text });
  const align = input.layout.align === 'center' ? 'center' : direction === 'rtl' ? 'right' : 'left';
  const scale = layer.role === 'title' ? 1.6 : 1;
  const style = {
    display: 'flex',
    direction,
    textAlign: align,
    fontSize: Math.round(input.layout.font_size * scale),
    lineHeight: 1.4,
    color: layer.color ?? input.layout.text_color,
    textShadow: '0 2px 8px rgba(0,0,0,0.55)',
    ...(layer.backdrop ? BACKDROP : {}),
  };
  return { type: 'div', key: `layer-${index}`, props: { style, children: layer.text } };
}

function canvasNode(input: CoverOverlayInput): Node {
  const { size } = input;
  const safe = size.safe_area;
  const area: Node = {
    type: 'div',
    props: {
      style: {
        ...{ position: 'absolute', top: safe.top, bottom: safe.bottom, right: safe.start },
        ...{ left: safe.end, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' },
        alignItems: input.layout.align === 'center' ? 'center' : 'stretch',
        gap: Math.round(input.layout.font_size * 0.5),
      },
      children: input.layers.map((_, index) => layerNode(input, index)),
    },
  };
  const style = {
    display: 'flex',
    width: size.width,
    height: size.height,
    fontFamily: 'Vazirmatn',
  };
  return { type: 'div', props: { style, children: area } };
}

export const renderCoverOverlay: CoverOverlay = async (input) => {
  const boxes: { left: number; top: number; width: number; height: number }[] = [];
  const svg = await satori(canvasNode(input) as never, {
    width: input.size.width,
    height: input.size.height,
    fonts: [{ name: 'Vazirmatn', data: await fontData(), weight: 400, style: 'normal' }],
    onNodeDetected: (node) => {
      if (typeof node.key === 'string' && node.key.startsWith('layer-')) boxes.push(node);
    },
  });
  const png = new Resvg(svg, { fitTo: { mode: 'original' } }).render().asPng();
  return {
    png,
    boxes: boxes.map(({ left, top, width, height }) => ({ left, top, width, height })),
  };
};
