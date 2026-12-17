import { describe, expect, it } from 'vitest';
import type { Asset } from './asset-model.ts';
import {
  choicesFor,
  decibelsOf,
  editTracks,
  move,
  newItem,
  secondsOf,
  timelineOf,
  type EditItem,
  type EditTrack,
  type Timeline,
} from './video-model.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const video = (id: string) => ({ id, current_version: 2 }) as Asset;

const item = (type: EditItem['type'], fields: Partial<EditItem>, source?: Asset): EditItem => ({
  ...newItem(type, source, 'fa'),
  ...fields,
});
const track = (kind: EditTrack['kind'], items: EditItem[]): EditTrack => ({
  key: kind,
  kind,
  items,
});

/** Two clips with a crossfade, a text card over them and music, typed in Persian digits. */
const form = () => [
  track('visual', [
    item('clip', { in: '۰', out: '۳' }, video(A)),
    item('clip', { in: '۱۰', out: '۱۲٫۵', crossfade: true }, video(B)),
  ]),
  track('visual', [item('text', { text: ' سلام ', gap: '۰٫۵', duration: '۲' })]),
  track('audio', [item('audio', { out: '۵', gain_db: '−۶' }, video(A))]),
];

describe('video editor model', () => {
  it('reads seconds and decibels in Persian or Latin digits', () => {
    expect(['۲٫۵', '2.5', '۱۰٬۸۰۰', ' ۳ '].map(secondsOf)).toEqual([2.5, 2.5, 10800, 3]);
    expect(['', 'abc', '1.2345', '-1'].map(secondsOf)).toEqual([null, null, null, null]);
    expect(['−۶', '-6', '۳', 'x'].map(decibelsOf)).toEqual([-6, -6, 3, null]);
  });

  it('places items in order: a crossfade starts half a second before the previous end', () => {
    const built = timelineOf(form());
    expect(built).toEqual({
      timeline: {
        tracks: [
          {
            kind: 'visual',
            items: [
              {
                type: 'clip',
                asset_id: A,
                version: 2,
                start: 0,
                in: 0,
                out: 3,
                crossfade: 0,
                muted: false,
              },
              {
                type: 'clip',
                asset_id: B,
                version: 2,
                start: 2.5,
                in: 10,
                out: 12.5,
                crossfade: 0.5,
                muted: false,
              },
            ],
          },
          {
            kind: 'visual',
            items: [
              {
                type: 'text',
                text: 'سلام',
                color: '#FFFFFF',
                role: 'card',
                start: 0.5,
                duration: 2,
                crossfade: 0,
              },
            ],
          },
          {
            kind: 'audio',
            items: [
              {
                type: 'audio',
                asset_id: A,
                version: 2,
                start: 0,
                in: 0,
                out: 5,
                gain_db: -6,
                fade_in: 0,
                fade_out: 0,
              },
            ],
          },
        ],
      },
    });
  });

  it('keeps gaps, crossfades and audio fades of a saved timeline through the form', () => {
    const saved: Timeline = {
      tracks: [
        {
          kind: 'visual',
          items: [
            { type: 'image', asset_id: A, version: 1, start: 1, duration: 3 },
            { type: 'clip', asset_id: B, version: 1, start: 6, in: 0, out: 2, crossfade: 0 },
            { type: 'clip', asset_id: B, version: 1, start: 7, in: 4, out: 6, crossfade: 1 },
          ],
        },
        {
          kind: 'audio',
          items: [{ type: 'audio', asset_id: A, version: 1, start: 2, in: 0, out: 4, fade_in: 1 }],
        },
      ],
    };
    const tracks = editTracks(saved, 'fa');
    expect(tracks[0]?.items.map((entry) => [entry.gap, entry.crossfade])).toEqual([
      ['۱', false],
      ['۲', false],
      ['۰', true],
    ]);
    const again = timelineOf(tracks);
    if (!('timeline' in again)) throw new Error('refused');
    expect(again.timeline.tracks.map((entry) => entry.items.map((one) => one.start))).toEqual([
      [1, 6, 7],
      [2],
    ]);
    expect(again.timeline.tracks[1]?.items[0]).toMatchObject({ fade_in: 1, fade_out: 0 });
  });

  it('keeps a text item’s role through the form; a new one is a card (T-557)', () => {
    const text = { type: 'text', text: 'زیرنویس', start: 0, duration: 2 } as const;
    const saved: Timeline = {
      tracks: [{ kind: 'visual', items: [{ ...text, role: 'subtitle' }, { ...text, start: 2 }] }],
    };
    const again = timelineOf(editTracks(saved, 'fa'));
    if (!('timeline' in again)) throw new Error('refused');
    expect(again.timeline.tracks[0]?.items.map((one) => 'role' in one && one.role)).toEqual([
      'subtitle',
      'card',
    ]);
    expect(newItem('text', undefined, 'fa').role).toBe('card');
  });

  it('names the first problem and where it is', () => {
    const problem = timelineOf;
    const empty = form();
    empty[1] = track('visual', [item('text', { text: '  ' })]);
    expect(problem(empty)).toEqual({ problem: { key: 'video.problem.text', track: 1, item: 0 } });
    const short = form();
    short[0] = track('visual', [
      item('clip', { out: '۳' }, video(A)),
      item('clip', { out: '۰٫۴', crossfade: true }, video(B)),
    ]);
    expect(problem(short)).toEqual({
      problem: { key: 'video.problem.crossfade', track: 0, item: 1 },
    });
    const long = [track('visual', [item('image', { duration: '۶۰۱' }, video(A))])];
    expect(problem(long)).toEqual({ problem: { key: 'video.problem.tooLong', track: 0, item: 0 } });
    const typo = [track('audio', [item('audio', { out: 'ده' }, video(A))])];
    expect(problem(typo)).toEqual({ problem: { key: 'video.problem.number', track: 0, item: 0 } });
    const missing = [track('visual', [item('clip', {})])];
    expect(problem(missing)).toEqual({
      problem: { key: 'video.problem.asset', track: 0, item: 0 },
    });
  });

  it('offers usable assets of the unit by use and moves entries', () => {
    const assets = [
      { id: 'v', kind: 'video', business_unit_id: 'u1', licence_expired: false },
      { id: 'a', kind: 'audio', business_unit_id: 'u1', licence_expired: false },
      { id: 'old', kind: 'video', business_unit_id: 'u1', licence_expired: true },
      { id: 'other', kind: 'video', business_unit_id: 'u2', licence_expired: false },
    ] as Asset[];
    const ids = (type: EditItem['type']) => choicesFor(assets, 'u1', type).map((asset) => asset.id);
    expect([ids('clip'), ids('audio'), ids('image')]).toEqual([['v'], ['v', 'a'], []]);
    expect(move(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(move(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
  });
});
