import { describe, expect, it } from 'vitest';
import type { Block } from './draft-body.ts';
import { scriptTimeline } from './video-script.ts';
import { durationOf, endOf, type Timeline, type VisualItem } from './video-timeline.ts';

const IMAGE = { asset_id: '11111111-1111-4111-8111-111111111111', version: 2 };
const block = (type: Block['type'], text: string): Block => ({
  type,
  dir: 'auto',
  text,
  asset_id: null,
});
const words = (count: number) =>
  Array.from({ length: count }, (_, index) => `واژه${index + 1}`).join(' ');

const script: Block[] = [
  block('heading', 'معرفی'),
  block('paragraph', 'این محصول ۳ ویژگی دارد.'),
  block('paragraph', words(30)),
  { ...block('image', ''), asset_id: IMAGE.asset_id },
  block('heading', 'جمع‌بندی'),
  block('paragraph', words(12)),
  block('cta', 'همین امروز بخرید'),
];
const sceneTexts = script.filter((item) => !['heading', 'image'].includes(item.type));

const built = (blocks: Block[], image: typeof IMAGE | null = IMAGE) => {
  const timeline = scriptTimeline({ title: 'ویدئوی پاییز', blocks, image });
  if (typeof timeline === 'string') throw new Error(timeline);
  return timeline;
};
const itemsOf = (timeline: Timeline, index: number) =>
  (timeline.tracks[index]?.items ?? []) as VisualItem[];
const spans = (items: VisualItem[]) => items.map((item) => [item.start, endOf(item)]);

describe('scriptTimeline (T-557)', () => {
  it('gives one scene per text block, as long as its subtitles take to read', () => {
    const timeline = built(script);
    const [images, cards, subtitles] = [0, 1, 2].map((index) => itemsOf(timeline, index));
    expect(timeline.tracks).toHaveLength(3);
    expect(cards?.map((item) => item.type === 'text' && [item.text, item.role])).toEqual([
      ['معرفی', 'card'],
      ['معرفی', 'card'],
      ['جمع‌بندی', 'card'],
      ['جمع‌بندی', 'card'],
    ]);
    // One image under the whole video.
    expect(spans(images ?? [])).toEqual([[0, durationOf(timeline)]]);
    expect(images?.[0]).toMatchObject({ type: 'image', ...IMAGE });
    const lengths = (cards ?? []).map((item) => endOf(item) - item.start);
    expect(lengths[0]).toBe(1.6); // 23 characters at 15 a second, at least 1.5 s
    expect(lengths[1]).toBeGreaterThan(lengths[2] as number);
    expect(lengths[3]).toBe(1.5); // a short call to action lasts the minimum
    expect(durationOf(timeline)).toBeCloseTo(
      lengths.reduce((a, b) => a + b, 0),
      6,
    );
    expect(subtitles?.every((item) => item.type === 'text' && item.role === 'subtitle')).toBe(true);
  });

  it('covers each scene with its block’s subtitles, in order and without gaps', () => {
    const timeline = built(script);
    const cards = itemsOf(timeline, 1);
    const subtitles = itemsOf(timeline, 2);
    cards.forEach((card, index) => {
      const inside = subtitles.filter(
        (cue) => cue.start >= card.start && endOf(cue) <= endOf(card),
      );
      expect(inside[0]?.start).toBe(card.start);
      expect(endOf(inside.at(-1) as VisualItem)).toBeCloseTo(endOf(card), 6);
      inside
        .slice(1)
        .forEach((cue, at) => expect(cue.start).toBeCloseTo(endOf(inside[at] as VisualItem), 6));
      const text = inside.map((cue) => (cue.type === 'text' ? cue.text : '')).join(' ');
      expect(text).toBe(sceneTexts[index]?.text);
      inside.forEach((cue) =>
        expect(cue.type === 'text' && cue.text.length).toBeLessThanOrEqual(85),
      );
    });
  });

  it('uses the title as the card before any heading and draws no image track without one', () => {
    const timeline = built([block('paragraph', 'سلام')], null);
    expect(timeline.tracks).toHaveLength(2);
    expect(itemsOf(timeline, 0)[0]).toMatchObject({ type: 'text', text: 'ویدئوی پاییز' });
    expect(durationOf(timeline)).toBe(1.5);
  });

  it('refuses a script with no text block, or one too long for a timeline', () => {
    const empty = [block('heading', 'فقط عنوان'), block('paragraph', '   ')];
    expect(scriptTimeline({ title: 'x', blocks: empty, image: null })).toBe('VIDEO_EMPTY');
    const long = [block('paragraph', words(2000))];
    expect(scriptTimeline({ title: 'x', blocks: long, image: null })).toBe('SCRIPT_TOO_LONG');
    // 1 image + 32 cards + 32 cues = 65 items > 64.
    const many = Array.from({ length: 32 }, () => block('quote', 'کوتاه'));
    expect(scriptTimeline({ title: 'x', blocks: many, image: IMAGE })).toBe('SCRIPT_TOO_LONG');
  });
});
