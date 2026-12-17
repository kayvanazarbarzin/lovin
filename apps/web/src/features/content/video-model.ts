// Video editor model (T-556, ADR-013 §1): the API's project, timeline and render shapes, and the
// form the editor keeps. Items of a track play in order: the first one starts after its `gap`,
// each next one either cuts (after the previous end plus its gap) or crossfades (CROSSFADE seconds
// before the previous end). Times are typed in seconds, Persian digits accepted. The API checks
// every rule again.
import { formatNumber, toLatinDigits, type Locale, type MessageKey } from '@lavin/i18n';
import type { Asset } from './asset-model.ts';

export const PRESETS = ['9:16', '1:1', '16:9'] as const;
export type Preset = (typeof PRESETS)[number];
export const PRESET_NAMES = {
  '9:16': 'video.frame.portrait',
  '1:1': 'video.frame.square',
  '16:9': 'video.frame.landscape',
} as const satisfies Record<Preset, MessageKey>;
export const ITEM_TYPES = ['clip', 'image', 'text', 'audio'] as const;
export type ItemType = (typeof ITEM_TYPES)[number];
/** A text item is a large card or a small subtitle in the bottom band (T-557). */
export const TEXT_ROLES = ['card', 'subtitle'] as const;
export type TextRole = (typeof TEXT_ROLES)[number];
export const MAX_TRACKS = 8;
export const CROSSFADE = 0.5;
const MAX_SECONDS = 600;

interface Placed {
  start: number;
  crossfade?: number;
}
type Source = { asset_id: string; version: number };
export type ClipItem = Placed & Source & { type: 'clip'; in: number; out: number; muted?: boolean };
export type ImageItem = Placed & Source & { type: 'image'; duration: number };
export type TextItem = Placed & {
  type: 'text';
  text: string;
  color?: string;
  role?: TextRole;
  duration: number;
};
export type AudioItem = Source & {
  type: 'audio';
  start: number;
  in: number;
  out: number;
  gain_db?: number;
  fade_in?: number;
  fade_out?: number;
};
export type VisualItem = ClipItem | ImageItem | TextItem;
export type Track = { kind: 'visual'; items: VisualItem[] } | { kind: 'audio'; items: AudioItem[] };
export interface Timeline {
  tracks: Track[];
}

export interface VideoProject {
  id: string;
  business_unit_id: string;
  title: string;
  preset: Preset;
  timeline: Timeline;
  version: number;
  updated_at: string;
}
export type VideoSummary = Omit<VideoProject, 'timeline'>;

export interface RenderJob {
  id: string;
  kind: 'preview' | 'compose';
  status: 'queued' | 'running' | 'done' | 'failed';
  error: string | null;
  result: { outputs?: { asset_id: string }[] } | null;
  created_at: string;
}

/** One item as the form holds it: numbers stay the text the user typed. */
export interface EditItem {
  key: string;
  type: ItemType;
  asset_id: string;
  version: number;
  text: string;
  color: string;
  role: TextRole;
  gap: string;
  in: string;
  out: string;
  duration: string;
  crossfade: boolean;
  crossfadeSeconds: number;
  muted: boolean;
  gain_db: string;
  /** Audio fades set through the API, kept as they are (the editor does not change them). */
  fades: { fade_in: number; fade_out: number };
}
export interface EditTrack {
  key: string;
  kind: 'visual' | 'audio';
  items: EditItem[];
}

let counter = 0;
export const newKey = () => `k${String((counter += 1))}`;

/** Seconds typed as `۲٫۵`, `2.5` or `۱۰٬۸۰۰`, with at most 3 decimals; else null. */
export function secondsOf(text: string): number | null {
  const plain = toLatinDigits(text.trim())
    .replace(/[,٬\s]/gu, '')
    .replace('٫', '.');
  return /^\d{1,5}(\.\d{1,3})?$/u.test(plain) ? Number(plain) : null;
}

const round = (value: number) => Math.round(value * 1000) / 1000;
const show = (value: number, locale: Locale) => formatNumber(round(value), locale);

/** The asset kinds an item may use (audio may come from a video's sound). */
export const kindsFor = (type: ItemType): Asset['kind'][] =>
  type === 'clip'
    ? ['video']
    : type === 'image'
      ? ['image']
      : type === 'audio'
        ? ['audio', 'video']
        : [];

export function choicesFor(assets: Asset[], unitId: string, type: ItemType) {
  const kinds = kindsFor(type);
  return assets.filter(
    (asset) =>
      asset.business_unit_id === unitId && kinds.includes(asset.kind) && !asset.licence_expired,
  );
}

export function newItem(type: ItemType, source: Asset | undefined, locale: Locale): EditItem {
  const number = (value: number) => show(value, locale);
  return {
    key: newKey(),
    type,
    asset_id: source?.id ?? '',
    version: source?.current_version ?? 1,
    text: '',
    color: '#FFFFFF',
    role: 'card',
    gap: number(0),
    in: number(0),
    out: number(type === 'audio' ? 10 : 5),
    duration: number(3),
    crossfade: false,
    crossfadeSeconds: CROSSFADE,
    muted: false,
    gain_db: number(0),
    fades: { fade_in: 0, fade_out: 0 },
  };
}

const lengthOf = (item: VisualItem | AudioItem) =>
  item.type === 'clip' || item.type === 'audio' ? item.out - item.in : item.duration;

function editItem(item: VisualItem | AudioItem, previousEnd: number | null, locale: Locale) {
  const number = (value: number) => show(value, locale);
  const crossfade = 'crossfade' in item ? (item.crossfade ?? 0) : 0;
  const base = newItem(item.type, undefined, locale);
  return {
    ...base,
    asset_id: 'asset_id' in item ? item.asset_id : '',
    version: 'version' in item ? item.version : 1,
    text: item.type === 'text' ? item.text : '',
    color: item.type === 'text' ? (item.color ?? '#FFFFFF') : base.color,
    role: item.type === 'text' ? (item.role ?? 'card') : base.role,
    gap: number(crossfade > 0 ? 0 : item.start - (previousEnd ?? 0)),
    in: 'in' in item ? number(item.in) : base.in,
    out: 'out' in item ? number(item.out) : base.out,
    duration: 'duration' in item ? number(item.duration) : base.duration,
    crossfade: crossfade > 0 && previousEnd !== null,
    crossfadeSeconds: crossfade > 0 ? crossfade : CROSSFADE,
    muted: item.type === 'clip' ? Boolean(item.muted) : false,
    gain_db: item.type === 'audio' ? number(item.gain_db ?? 0) : base.gain_db,
    fades:
      item.type === 'audio'
        ? { fade_in: item.fade_in ?? 0, fade_out: item.fade_out ?? 0 }
        : base.fades,
  };
}

/** The form of a saved timeline. */
export function editTracks(timeline: Timeline, locale: Locale): EditTrack[] {
  return timeline.tracks.map((track) => {
    let previousEnd: number | null = null;
    const items = (track.items as (VisualItem | AudioItem)[]).map((item) => {
      const edit = editItem(item, previousEnd, locale);
      previousEnd = item.start + lengthOf(item);
      return edit;
    });
    return { key: newKey(), kind: track.kind, items };
  });
}

export interface Problem {
  key: MessageKey;
  track: number;
  item: number;
}
type Built<T> = { ok: true; value: T } | { ok: false; problem: MessageKey };

function lengthFrom(item: EditItem): Built<Span> {
  if (item.type === 'clip' || item.type === 'audio') {
    const from = secondsOf(item.in);
    const to = secondsOf(item.out);
    if (from === null || to === null) return { ok: false, problem: 'video.problem.number' };
    return { ok: true, value: { length: round(to - from), in: from, out: to } };
  }
  const duration = secondsOf(item.duration);
  if (duration === null) return { ok: false, problem: 'video.problem.number' };
  return { ok: true, value: { length: duration } };
}

type Span = { length: number; in?: number; out?: number };

function apiItem(item: EditItem, start: number, span: Span): VisualItem | AudioItem {
  const crossfade = item.crossfade ? item.crossfadeSeconds : 0;
  const source = { asset_id: item.asset_id, version: item.version };
  const range = { in: span.in ?? 0, out: span.out ?? 0 };
  const duration = span.length;
  if (item.type === 'clip')
    return { type: 'clip', ...source, start, ...range, crossfade, muted: item.muted };
  if (item.type === 'image') return { type: 'image', ...source, start, duration, crossfade };
  if (item.type === 'text') {
    const text = { text: item.text.trim(), color: item.color, role: item.role };
    return { type: 'text', ...text, start, duration, crossfade };
  }
  const gain_db = decibelsOf(item.gain_db) ?? 0;
  return { type: 'audio', ...source, start, ...range, gain_db, ...item.fades };
}

/** A gain in dB: `−۶`, `-6` or `3`. */
export function decibelsOf(text: string): number | null {
  const plain = toLatinDigits(text.trim()).replace(/^[−-]/u, '-');
  const negative = plain.startsWith('-');
  const value = secondsOf(negative ? plain.slice(1) : plain);
  return value === null ? null : negative ? -value : value;
}

function itemProblem(item: EditItem, length: number, previous: number | null): MessageKey | null {
  if (item.type === 'text' && !item.text.trim()) return 'video.problem.text';
  if (item.type !== 'text' && !item.asset_id) return 'video.problem.asset';
  if (length < 0.1) return 'video.problem.length';
  if (item.type === 'audio' && decibelsOf(item.gain_db) === null) return 'video.problem.number';
  const fades = item.crossfade && previous !== null;
  if (fades && (item.crossfadeSeconds >= length || item.crossfadeSeconds >= previous))
    return 'video.problem.crossfade';
  return null;
}

/** The API timeline of the form, or the first problem with where it is. */
export function timelineOf(tracks: EditTrack[]): { timeline: Timeline } | { problem: Problem } {
  const out: Track[] = [];
  for (const [trackAt, track] of tracks.entries()) {
    let end = 0;
    let previous: number | null = null;
    const items = [];
    for (const [at, item] of track.items.entries()) {
      const where = { track: trackAt, item: at };
      const span = lengthFrom(item);
      if (!span.ok) return { problem: { key: span.problem, ...where } };
      const gap = secondsOf(item.gap);
      if (gap === null) return { problem: { key: 'video.problem.number', ...where } };
      const problem = itemProblem(item, span.value.length, previous);
      if (problem) return { problem: { key: problem, ...where } };
      const fades = track.kind === 'visual' && item.crossfade && previous !== null;
      const start = round(fades ? end - item.crossfadeSeconds : end + gap);
      end = round(start + span.value.length);
      if (end > MAX_SECONDS) return { problem: { key: 'video.problem.tooLong', ...where } };
      items.push(apiItem({ ...item, crossfade: fades }, start, span.value));
      previous = span.value.length;
    }
    out.push({ kind: track.kind, items } as Track);
  }
  return { timeline: { tracks: out } };
}

/** Moves one entry of a list up (−1) or down (+1); out of range leaves it as it is. */
export function move<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (target < 0 || target >= list.length) return list;
  const next = [...list];
  [next[index], next[target]] = [next[target] as T, next[index] as T];
  return next;
}

export const isActive = (job: RenderJob) => job.status === 'queued' || job.status === 'running';
export const outputOf = (job: RenderJob) =>
  job.status === 'done' ? job.result?.outputs?.[0]?.asset_id : undefined;
