// Subtitle bands for burn-in (T-518): satori lays a cue's lines (at most two, already broken by
// the API's Persian line rules) out in Vazirmatn, centred near the bottom of a transparent band of
// CUE_BAND's size, each line white on a translucent dark box, right to left for a Persian or Arabic
// transcript and otherwise by its first strong letter; resvg makes the PNG. The sandboxed media
// worker scales the band to the video's width and lays it over the video.
import { readFile } from 'node:fs/promises';
import { CUE_BAND, type SubtitleCue } from '@lavin/api';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import { directionOf } from './content-text.ts';

const fontFile = new URL('../../../packages/ui/src/fonts/Vazirmatn-Regular.ttf', import.meta.url);
let font: Promise<Buffer> | null = null;
const fontData = () => (font ??= readFile(fontFile));
const FONT_SIZE = 64;

const lineNode = (text: string, index: number, dir: 'rtl' | 'auto') => ({
  type: 'div',
  key: `line-${index}`,
  props: {
    style: {
      display: 'flex',
      direction: directionOf({ dir, text }),
      padding: '4px 24px',
      borderRadius: 12,
      backgroundColor: 'rgba(0,0,0,0.6)',
      color: '#ffffff',
      fontSize: FONT_SIZE,
      lineHeight: 1.35,
    },
    children: text,
  },
});

export const renderSubtitleCue: SubtitleCue = async (lines, direction) => {
  const band = {
    type: 'div',
    props: {
      style: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: 8,
        width: CUE_BAND.width,
        height: CUE_BAND.height,
        paddingBottom: 12,
        fontFamily: 'Vazirmatn',
      },
      children: lines.map((line, index) => lineNode(line, index, direction)),
    },
  };
  const svg = await satori(band as never, {
    ...CUE_BAND,
    fonts: [{ name: 'Vazirmatn', data: await fontData(), weight: 400, style: 'normal' }],
  });
  return new Resvg(svg, { fitTo: { mode: 'original' } }).render().asPng();
};
