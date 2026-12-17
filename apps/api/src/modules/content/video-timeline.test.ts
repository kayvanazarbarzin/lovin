import { describe, expect, it } from 'vitest';
import { frameSize, planOf } from './video-plan.ts';
import { durationOf, sourcesOf, timelineSchema } from './video-timeline.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const M = '33333333-3333-4333-8333-333333333333';
const clip = (start: number, range: [number, number], extra = {}) => ({
  type: 'clip',
  asset_id: A,
  version: 1,
  start,
  in: range[0],
  out: range[1],
  ...extra,
});

const threeTracks = {
  tracks: [
    {
      kind: 'visual',
      items: [clip(0, [0, 6]), clip(5, [10, 16], { asset_id: B, crossfade: 1 })],
    },
    { kind: 'visual', items: [{ type: 'text', text: 'سلام دنيا ۱۴۰۵', start: 1, duration: 3 }] },
    {
      kind: 'audio',
      items: [{ type: 'audio', asset_id: M, version: 2, start: 0, in: 0, out: 11, gain_db: -12 }],
    },
  ],
};

const issues = (timeline: unknown) =>
  timelineSchema.safeParse(timeline).error?.issues.map((issue) => issue.message) ?? [];

describe('timelineSchema', () => {
  it('accepts cuts, an exact crossfade, a text card and music; letters normalised, digits kept', () => {
    const timeline = timelineSchema.parse(threeTracks);
    expect(durationOf(timeline)).toBe(11);
    const card = timeline.tracks[1]?.items[0];
    expect(card).toMatchObject({ text: 'سلام دنیا ۱۴۰۵', color: '#FFFFFF', crossfade: 0 });
  });

  it('refuses a crossfade that does not overlap the previous item by exactly its length', () => {
    const items = [clip(0, [0, 6]), clip(5.5, [10, 16], { crossfade: 1 })];
    expect(issues({ tracks: [{ kind: 'visual', items }] })).toEqual([
      'a crossfade starts exactly `crossfade` seconds before the previous item ends',
    ]);
  });

  it('refuses overlap without a crossfade, a first item that crossfades and items out of order', () => {
    const overlap = [clip(0, [0, 6]), clip(5, [0, 3])];
    expect(issues({ tracks: [{ kind: 'visual', items: overlap }] })).toEqual([
      'an item starts after the previous ends',
    ]);
    const first = [clip(0, [0, 6], { crossfade: 1 })];
    expect(issues({ tracks: [{ kind: 'visual', items: first }] })).toEqual([
      'the first item of a track cannot crossfade',
    ]);
    const unordered = [clip(10, [0, 2]), clip(0, [0, 2])];
    expect(issues({ tracks: [{ kind: 'visual', items: unordered }] })).toContain(
      'items are in order of their start',
    );
  });

  it('refuses more than 8 tracks, an item past 600 s and an inverted clip', () => {
    const track = { kind: 'visual', items: [] };
    expect(issues({ tracks: Array.from({ length: 9 }, () => track) })).toHaveLength(1);
    const late = [clip(590, [0, 20])];
    expect(issues({ tracks: [{ kind: 'visual', items: late }] })).toEqual([
      'the timeline ends by 600 seconds',
    ]);
    const inverted = [clip(0, [5, 2])];
    expect(issues({ tracks: [{ kind: 'visual', items: inverted }] })).toEqual([
      'an item lasts 0.1 to 600 seconds',
    ]);
  });

  it('refuses a fade longer than its audio item and more than 16 source versions', () => {
    const music = { type: 'audio', asset_id: M, version: 1, start: 0, in: 0, out: 1, fade_out: 2 };
    expect(issues({ tracks: [{ kind: 'audio', items: [music] }] })).toEqual([
      'a fade is not longer than its item',
    ]);
    const many = Array.from({ length: 17 }, (_, index) =>
      clip(index, [0, 1], { version: index + 1 }),
    );
    expect(issues({ tracks: [{ kind: 'visual', items: many }] })).toEqual([
      'at most 16 source versions',
    ]);
  });

  it('lists every source once per use', () => {
    const sources = sourcesOf(timelineSchema.parse(threeTracks));
    expect(sources).toEqual([
      { asset_id: A, version: 1, use: 'clip' },
      { asset_id: B, version: 1, use: 'clip' },
      { asset_id: M, version: 2, use: 'audio' },
    ]);
  });
});

describe('planOf', () => {
  it('sizes the preset by its short side', () => {
    expect(frameSize('9:16', 360)).toEqual({ width: 360, height: 640 });
    expect(frameSize('16:9', 480)).toEqual({ width: 854, height: 480 });
    expect(frameSize('1:1', 1080)).toEqual({ width: 1080, height: 1080 });
  });

  it('draws tracks bottom first and fades each clip sound with its crossfades', () => {
    const plan = planOf(timelineSchema.parse(threeTracks), { preset: '9:16', short: 360 });
    expect(plan).toMatchObject({ width: 360, height: 640, duration: 11 });
    expect(plan.layers.map((layer) => [layer.type, layer.start, layer.in, layer.length])).toEqual([
      ['clip', 0, 0, 6],
      ['clip', 5, 10, 6],
      ['text', 1, 0, 3],
    ]);
    expect(plan.layers[1]?.crossfade).toBe(1);
    expect(
      plan.audio.map((sound) => [
        sound.source.asset_id,
        sound.gain_db,
        sound.fade_in,
        sound.fade_out,
      ]),
    ).toEqual([
      [A, 0, 0, 1],
      [B, 0, 1, 0],
      [M, -12, 0, 0],
    ]);
    expect(plan.sources).toEqual([
      { asset_id: A, version: 1 },
      { asset_id: B, version: 1 },
      { asset_id: M, version: 2 },
    ]);
  });

  it('leaves a muted clip out of the sound but keeps it as a source', () => {
    const items = [clip(0, [0, 4], { muted: true })];
    const plan = planOf(timelineSchema.parse({ tracks: [{ kind: 'visual', items }] }), {
      preset: '1:1',
      short: 360,
    });
    expect(plan.audio).toEqual([]);
    expect(plan.sources).toEqual([{ asset_id: A, version: 1 }]);
  });
});
