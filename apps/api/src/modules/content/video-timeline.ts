// Video project timelines (T-555, ADR-013 §1). Up to 8 tracks: visual tracks of clips (an asset
// version's in/out), images and text cards, drawn bottom track first, and audio tracks (gain,
// fades). On a visual track an item either cuts — it starts at or after the previous item's end —
// or crossfades: it starts exactly `crossfade` seconds before the previous item ends and fades in
// over it. Audio items on one track do not overlap. Times are seconds. A text item is a card or a
// subtitle (T-557).
import { z } from 'zod';

export const MAX_SECONDS = 600;
export const MAX_TRACKS = 8;
export const MAX_ITEMS = 64;
/** Distinct asset versions one timeline may use (each is copied into the job directory). */
const MAX_SOURCES = 16;
const MAX_SOURCE_SECONDS = 3 * 3600;
const EPSILON = 0.001;

const time = z.number().min(0).max(MAX_SECONDS);
const point = z.number().min(0).max(MAX_SOURCE_SECONDS);
const span = z.number().min(0.1).max(MAX_SECONDS);
const crossfade = z.number().min(0).max(5).default(0);
const source = { asset_id: z.guid(), version: z.int().min(1) };
// Letters are normalised; digits stay as typed, since the text is drawn on the video.
const cardText = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .transform((text) => text.normalize('NFC').replace(/[يى]/gu, 'ی').replace(/ك/gu, 'ک'));

const clip = z.strictObject({
  type: z.literal('clip'),
  ...source,
  start: time,
  in: point,
  out: point,
  crossfade,
  muted: z.boolean().default(false),
});
const image = z.strictObject({
  type: z.literal('image'),
  ...source,
  start: time,
  duration: span,
  crossfade,
});
const TEXT_ROLES = ['card', 'subtitle'] as const;
// A card is drawn large above the lower band, a subtitle small in it (T-557), so both can show.
const text = z.strictObject({
  type: z.literal('text'),
  text: cardText,
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#FFFFFF'),
  role: z.enum(TEXT_ROLES).default('card'),
  start: time,
  duration: span,
  crossfade,
});
const audio = z.strictObject({
  type: z.literal('audio'),
  ...source,
  start: time,
  in: point,
  out: point,
  gain_db: z.number().min(-60).max(12).default(0),
  fade_in: z.number().min(0).max(10).default(0),
  fade_out: z.number().min(0).max(10).default(0),
});
const visualItem = z.discriminatedUnion('type', [clip, image, text]);
const track = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('visual'), items: z.array(visualItem).max(MAX_ITEMS) }),
  z.strictObject({ kind: z.literal('audio'), items: z.array(audio).max(MAX_ITEMS) }),
]);

export type VisualItem = z.infer<typeof visualItem>;
export type AudioItem = z.infer<typeof audio>;
type Item = VisualItem | AudioItem;

/** How long an item plays on the timeline. */
export const lengthOf = (item: Item) =>
  item.type === 'clip' || item.type === 'audio' ? item.out - item.in : item.duration;
export const endOf = (item: Item) => item.start + lengthOf(item);

type Issue = { message: string; path: (string | number)[] };

/** Why item `index` of a track may not follow the one before it, or null. */
function orderIssue(items: Item[], index: number): string | null {
  const item = items[index] as Item;
  const length = lengthOf(item);
  if (length < 0.1 || length > MAX_SECONDS) return 'an item lasts 0.1 to 600 seconds';
  if (endOf(item) > MAX_SECONDS + EPSILON) return 'the timeline ends by 600 seconds';
  if (item.type === 'audio' && Math.max(item.fade_in, item.fade_out) > length)
    return 'a fade is not longer than its item';
  const fade = item.type === 'audio' ? 0 : item.crossfade;
  const previous = items[index - 1];
  if (!previous) return fade > 0 ? 'the first item of a track cannot crossfade' : null;
  if (item.start + EPSILON < previous.start) return 'items are in order of their start';
  if (fade === 0)
    return item.start + EPSILON < endOf(previous) ? 'an item starts after the previous ends' : null;
  if (Math.abs(endOf(previous) - fade - item.start) > EPSILON)
    return 'a crossfade starts exactly `crossfade` seconds before the previous item ends';
  return fade >= length || fade >= lengthOf(previous)
    ? 'a crossfade is shorter than both items'
    : null;
}

function timelineIssues(tracks: { items: Item[] }[]): Issue[] {
  const issues: Issue[] = [];
  const count = tracks.reduce((sum, track) => sum + track.items.length, 0);
  if (count > MAX_ITEMS) issues.push({ message: `at most ${MAX_ITEMS} items`, path: ['tracks'] });
  const sources = new Set(
    tracks.flatMap((track) =>
      track.items.flatMap((item) =>
        item.type === 'text' ? [] : `${item.asset_id}/${item.version}`,
      ),
    ),
  );
  if (sources.size > MAX_SOURCES)
    issues.push({ message: `at most ${MAX_SOURCES} source versions`, path: ['tracks'] });
  tracks.forEach((track, trackIndex) =>
    track.items.forEach((_, index) => {
      const message = orderIssue(track.items, index);
      if (message) issues.push({ message, path: ['tracks', trackIndex, 'items', index] });
    }),
  );
  return issues;
}

export const timelineSchema = z
  .strictObject({ tracks: z.array(track).max(MAX_TRACKS) })
  .superRefine((value, context) => {
    for (const issue of timelineIssues(value.tracks))
      context.addIssue({ code: 'custom', message: issue.message, path: issue.path });
  });
export type Timeline = z.infer<typeof timelineSchema>;

export const PRESETS = ['9:16', '1:1', '16:9'] as const;
export type Preset = (typeof PRESETS)[number];

/** The timeline's length: the latest end of any item (0 when empty). */
export const durationOf = (timeline: Timeline) =>
  Math.max(0, ...timeline.tracks.flatMap((track) => track.items.map(endOf)));

export interface SourceRef {
  asset_id: string;
  version: number;
  /** What the asset must be: a clip needs a video, an image an image, audio either. */
  use: 'clip' | 'image' | 'audio';
}

/** Every asset version the timeline uses, once per asset version and use. */
export function sourcesOf(timeline: Timeline): SourceRef[] {
  const refs = new Map<string, SourceRef>();
  for (const item of timeline.tracks.flatMap((track): Item[] => track.items)) {
    if (item.type === 'text') continue;
    const ref = { asset_id: item.asset_id, version: item.version, use: item.type };
    refs.set(`${ref.asset_id}/${ref.version}/${ref.use}`, ref);
  }
  return [...refs.values()];
}
