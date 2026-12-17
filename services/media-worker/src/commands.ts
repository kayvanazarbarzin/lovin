// The FFmpeg and ffprobe command lines of a media job (T-516, ADR-010): pure argv lists, so they
// are reviewed and tested without running anything. Every input is opened with only the `file`
// protocol (the build has no network protocols either); clips and transcodes become WebM (VP9 +
// Opus, both BSD-licensed, linked into an LGPL build), frames JPEG. A clip may be cropped to 9:16
// around the centre with an even width. A cover (T-519) scales and crops the background (an image,
// or the frame at `at` of a video) to each size and lays that size's text overlay (a transparent
// PNG drawn by the Lavin worker) on top, as PNG. A transcript job (T-518) extracts the audio as
// 16 kHz mono PCM16 WAV for speech to text; a burn-in scales the subtitle bands the Lavin worker
// drew (an ffconcat list of PNGs, each shown for its cue's time) to the video's width and lays them
// over its bottom, as WebM of the same duration.
export type JobKind =
  'probe' | 'clips' | 'frames' | 'transcode' | 'cover' | 'transcript' | 'burn_in';

export interface CoverSize {
  name: string;
  width: number;
  height: number;
  /** File name of the size's overlay inside the job directory. */
  overlay: string;
}

export interface JobSpec {
  kind: JobKind;
  ranges?: { start: number; end: number }[];
  crop916?: boolean;
  at?: number[];
  /** Cover: the frame of a video background, in seconds. */
  frame?: number | null;
  sizes?: CoverSize[];
  /** Burn-in: the ffconcat list of subtitle bands inside the job directory. */
  cues?: string;
}

const INPUT = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file'];
export const VP9 = [
  '-c:v',
  'libvpx-vp9',
  '-deadline',
  'realtime',
  '-cpu-used',
  '8',
  '-b:v',
  '0',
  '-crf',
  '40',
];
export const OPUS = ['-c:a', 'libopus', '-b:a', '64k'];
const CROP_916 = 'crop=trunc(ih*9/16/2)*2:ih';
const seconds = (value: number) => value.toFixed(3);

export const probeArgs = (file: string) => [
  '-v',
  'error',
  '-protocol_whitelist',
  'file',
  '-show_entries',
  'format=duration:stream=codec_type,width,height:stream_side_data=rotation',
  '-of',
  'json',
  file,
];

export interface Command {
  args: string[];
  output: string;
}

function coverCommands(spec: JobSpec, dir: string): Command[] {
  const seek = spec.frame ? ['-ss', seconds(spec.frame)] : [];
  return (spec.sizes ?? []).map((size) => {
    const output = `${dir}/out/cover-${size.name}.png`;
    const { width: w, height: h } = size;
    const filter = `[0:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}[bg];[bg][1:v]overlay=0:0`;
    const background = [...INPUT, ...seek, '-i', `${dir}/input`];
    const overlay = ['-protocol_whitelist', 'file', '-i', `${dir}/${size.overlay}`];
    return {
      output,
      args: [...background, ...overlay, '-filter_complex', filter, '-frames:v', '1', '-y', output],
    };
  });
}

function transcriptCommand(dir: string, source: Probe): Command {
  if (!source.audio) throw new Error('MEDIA_NO_AUDIO');
  const output = `${dir}/out/audio.wav`;
  const audio = ['-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav'];
  return { output, args: [...INPUT, '-i', `${dir}/input`, ...audio, '-y', output] };
}

function burnInCommand(spec: JobSpec, dir: string, source: Probe): Command {
  if (!source.width || !spec.cues) throw new Error('MEDIA_NOT_VIDEO');
  const output = `${dir}/out/subtitled.webm`;
  const bands = ['-protocol_whitelist', 'file', '-f', 'concat', '-i', `${dir}/${spec.cues}`];
  const filter = `[1:v]scale=${source.width}:-2[band];[0:v][band]overlay=x=0:y=main_h-overlay_h-main_h/20:eof_action=repeat,format=yuv420p[v]`;
  const map = ['-filter_complex', filter, '-map', '[v]', '-map', '0:a?'];
  // A cue may end after the video: the overlay would hold the last frame until it does.
  const length = source.duration ? ['-t', seconds(source.duration)] : [];
  return {
    output,
    args: [
      ...INPUT,
      '-i',
      `${dir}/input`,
      ...bands,
      ...map,
      ...length,
      ...VP9,
      ...OPUS,
      '-y',
      output,
    ],
  };
}

function clipCommands(spec: JobSpec, dir: string): Command[] {
  return (spec.ranges ?? []).map((range, index) => {
    const output = `${dir}/out/clip-${index + 1}.webm`;
    const crop = spec.crop916 ? ['-vf', CROP_916] : [];
    const cut = ['-ss', seconds(range.start), '-to', seconds(range.end)];
    return {
      output,
      args: [...INPUT, '-i', `${dir}/input`, ...cut, ...crop, ...VP9, ...OPUS, '-y', output],
    };
  });
}

function frameCommands(spec: JobSpec, dir: string): Command[] {
  return (spec.at ?? []).map((at, index) => {
    const output = `${dir}/out/frame-${index + 1}.jpg`;
    const frame = ['-frames:v', '1', '-q:v', '3'];
    return {
      output,
      args: [...INPUT, '-ss', seconds(at), '-i', `${dir}/input`, ...frame, '-y', output],
    };
  });
}

const UNPROBED: Probe = { duration: null, width: null, height: null, video: false, audio: false };

/**
 * The commands of a job whose files are `<dir>/input` (and overlays or subtitle bands) with
 * outputs in `<dir>/out`; `source` is the probe of the input.
 */
export function commandsOf(spec: JobSpec, dir: string, source: Probe = UNPROBED): Command[] {
  if (spec.kind === 'cover') return coverCommands(spec, dir);
  if (spec.kind === 'transcript') return [transcriptCommand(dir, source)];
  if (spec.kind === 'burn_in') return [burnInCommand(spec, dir, source)];
  if (spec.kind === 'clips') return clipCommands(spec, dir);
  if (spec.kind === 'frames') return frameCommands(spec, dir);
  if (spec.kind === 'transcode') {
    const output = `${dir}/out/video.webm`;
    return [{ output, args: [...INPUT, '-i', `${dir}/input`, ...VP9, ...OPUS, '-y', output] }];
  }
  return [];
}

export interface Probe {
  duration: number | null;
  width: number | null;
  height: number | null;
  video: boolean;
  audio: boolean;
}

interface ProbedStream {
  codec_type?: string;
  width?: number;
  height?: number;
  side_data_list?: { rotation?: number }[];
}

/**
 * ffprobe's JSON (format duration, streams) as the facts a job result reports. Width and height
 * are as shown: a phone video stored landscape with a quarter-turn display matrix decodes upright.
 */
export function parseProbe(text: string): Probe {
  const json = JSON.parse(text) as { format?: { duration?: string }; streams?: ProbedStream[] };
  const streams = json.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const rotation = video?.side_data_list?.find((data) => data.rotation !== undefined)?.rotation;
  const turned = Math.abs(rotation ?? 0) % 180 === 90;
  const duration = Number(json.format?.duration);
  return {
    duration: Number.isFinite(duration) ? Math.round(duration * 1000) / 1000 : null,
    width: (turned ? video?.height : video?.width) ?? null,
    height: (turned ? video?.width : video?.height) ?? null,
    video: Boolean(video),
    audio: streams.some((stream) => stream.codec_type === 'audio'),
  };
}
