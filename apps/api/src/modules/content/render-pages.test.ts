import { CHANNEL_FORMATS_DEFAULT, channelFormatsSchema } from '@lavin/settings';
import { describe, expect, it } from 'vitest';
import type { Block } from './draft-body.ts';
import { canvasOf, pagesOf, textProblem } from './render-pages.ts';

const block = (type: Block['type'], text: string): Block => ({
  type,
  dir: 'auto',
  text,
  asset_id: type === 'image' ? '00000000-0000-4000-8000-000000000001' : null,
});
const blocks = [
  block('heading', 'یک'),
  block('paragraph', 'متن'),
  block('image', ''),
  block('heading', 'دو'),
  block('cta', 'بخرید'),
  block('paragraph', '  '),
];

describe('pagesOf', () => {
  it('draws text blocks only, on one page', () => {
    const pages = pagesOf('story', blocks);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.map((item) => item.type)).toEqual(['heading', 'paragraph', 'heading', 'cta']);
  });

  it('starts a carousel slide at every heading', () => {
    const slides = pagesOf('carousel', blocks).map((page) => page.map((item) => item.text));
    expect(slides).toEqual([
      ['یک', 'متن'],
      ['دو', 'بخرید'],
    ]);
  });
});

describe('textProblem', () => {
  const formats = CHANNEL_FORMATS_DEFAULT;

  it('accepts text within the channel limit', () => {
    expect(textProblem('post', pagesOf('post', blocks), formats)).toBeNull();
  });

  it('refuses empty, too long and too many slides', () => {
    expect(textProblem('story', [], formats)).toBe('NOTHING_TO_RENDER');
    const long = [[{ type: 'paragraph' as const, dir: 'auto' as const, text: 'ا'.repeat(301) }]];
    expect(textProblem('story', long, formats)).toBe('TEXT_TOO_LONG');
    const slides = Array.from({ length: 11 }, () => long[0] ?? []);
    expect(textProblem('carousel', slides, formats)).toBe('TOO_MANY_SLIDES');
  });
});

describe('channel formats', () => {
  it('derives the image height from the aspect ratio', () => {
    expect(canvasOf('story', CHANNEL_FORMATS_DEFAULT)).toMatchObject({ width: 1080, height: 1920 });
    expect(canvasOf('carousel', CHANNEL_FORMATS_DEFAULT)).toMatchObject({ height: 1350 });
    expect(canvasOf('email', CHANNEL_FORMATS_DEFAULT)).toEqual({ width: 600 });
  });

  it('rejects a safe area that leaves no room', () => {
    const post = { ...CHANNEL_FORMATS_DEFAULT.post };
    post.safe_area = { top: 600, bottom: 600, start: 0, end: 0 };
    const parsed = channelFormatsSchema.safeParse({ ...CHANNEL_FORMATS_DEFAULT, post });
    expect(parsed.success).toBe(false);
    expect(channelFormatsSchema.safeParse(CHANNEL_FORMATS_DEFAULT).success).toBe(true);
  });
});
