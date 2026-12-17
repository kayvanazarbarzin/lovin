// What a preview or compose job renders (T-555, ADR-013 §2): the preset's frame at a short side,
// the length, the visual layers in drawing order (bottom track first, each track's items in time
// order) and the audio entries — the audio items, and the sound of every clip that is not muted,
// faded in and out with its crossfades. The job keeps this plan; the worker turns its sources into
// files and its text cards into PNGs, and the sandboxed runner builds one FFmpeg graph from it.
import {
  durationOf,
  lengthOf,
  type AudioItem,
  type Preset,
  type Timeline,
  type VisualItem,
} from './video-timeline.ts';

type VisualTextRole = Extract<VisualItem, { type: 'text' }>['role'];

export interface PlanSource {
  asset_id: string;
  version: number;
}

export interface PlanLayer {
  type: VisualItem['type'];
  /** The clip's or image's asset version; null for a text card. */
  source: PlanSource | null;
  text: { text: string; color: string; role: VisualTextRole } | null;
  start: number;
  in: number;
  length: number;
  crossfade: number;
}

export interface PlanAudio {
  source: PlanSource;
  start: number;
  in: number;
  length: number;
  gain_db: number;
  fade_in: number;
  fade_out: number;
}

export interface RenderPlan {
  width: number;
  height: number;
  duration: number;
  layers: PlanLayer[];
  audio: PlanAudio[];
  /** Every asset version the output is made from, once. */
  sources: PlanSource[];
}

const even = (value: number) => Math.round(value / 2) * 2;

/** The frame of a preset whose short side is `short` pixels (both sides even). */
export function frameSize(preset: Preset, short: number) {
  const long = even((short * 16) / 9);
  if (preset === '1:1') return { width: short, height: short };
  return preset === '9:16' ? { width: short, height: long } : { width: long, height: short };
}

function layerOf(item: VisualItem): PlanLayer {
  const timing = { start: item.start, length: lengthOf(item), crossfade: item.crossfade };
  if (item.type === 'text')
    return {
      type: 'text',
      source: null,
      text: { text: item.text, color: item.color, role: item.role },
      in: 0,
      ...timing,
    };
  const source = { asset_id: item.asset_id, version: item.version };
  return { type: item.type, source, text: null, in: item.type === 'clip' ? item.in : 0, ...timing };
}

/** A clip's own sound, faded with its crossfade and the next item's. */
function clipSound(items: VisualItem[], index: number): PlanAudio | null {
  const item = items[index] as VisualItem;
  if (item.type !== 'clip' || item.muted) return null;
  const next = items[index + 1];
  return {
    source: { asset_id: item.asset_id, version: item.version },
    start: item.start,
    in: item.in,
    length: lengthOf(item),
    gain_db: 0,
    fade_in: item.crossfade,
    fade_out: next?.crossfade ?? 0,
  };
}

const soundOf = (item: AudioItem): PlanAudio => ({
  source: { asset_id: item.asset_id, version: item.version },
  start: item.start,
  in: item.in,
  length: lengthOf(item),
  gain_db: item.gain_db,
  fade_in: item.fade_in,
  fade_out: item.fade_out,
});

function distinctSources(layers: PlanLayer[], audio: PlanAudio[]) {
  const sources = new Map<string, PlanSource>();
  for (const source of [...layers.map((layer) => layer.source), ...audio.map((a) => a.source)])
    if (source) sources.set(`${source.asset_id}/${source.version}`, source);
  return [...sources.values()];
}

export function planOf(timeline: Timeline, output: { preset: Preset; short: number }): RenderPlan {
  const layers: PlanLayer[] = [];
  const audio: PlanAudio[] = [];
  for (const track of timeline.tracks) {
    if (track.kind === 'audio') {
      audio.push(...track.items.map(soundOf));
      continue;
    }
    track.items.forEach((item, index) => {
      layers.push(layerOf(item));
      const sound = clipSound(track.items, index);
      if (sound) audio.push(sound);
    });
  }
  const size = frameSize(output.preset, output.short);
  const duration = durationOf(timeline);
  return { ...size, duration, layers, audio, sources: distinctSources(layers, audio) };
}
