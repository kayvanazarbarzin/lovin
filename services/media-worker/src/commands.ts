// The FFmpeg and ffprobe command lines of a media job (T-516, ADR-010): pure argv lists, so they
// are reviewed and tested without running anything. Every input is opened with only the `file`
// protocol (the build has no network protocols either); clips and transcodes become WebM (VP9 +
// Opus, both BSD-licensed, linked into an LGPL build), frames JPEG. A clip may be cropped to 9:16
// around the centre with an even width. A cover (T-519) scales and crops the background (an image,
// or the frame at `at` of a video) to each size and lays that size's text overlay (a transparent
// PNG drawn by the Lavin worker) on top, as PNG.
export type JobKind = 'probe' | 'clips' | 'frames' | 'transcode' | 'cover';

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
}

const INPUT = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file'];
const VP9 = [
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
const OPUS = ['-c:a', 'libopus', '-b:a', '64k'];
const CROP_916 = 'crop=trunc(ih*9/16/2)*2:ih';
const seconds = (value: number) => value.toFixed(3);

export const probeArgs = (file: string) => [
  '-v',
  'error',
  '-protocol_whitelist',
  'file',
  '-show_entries',
  'format=duration:stream=codec_type,width,height',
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

/** The commands of a job whose files are `<dir>/input` (and overlays) with outputs in `<dir>/out`. */
export function commandsOf(spec: JobSpec, dir: string): Command[] {
  const input = `${dir}/input`;
  const out = `${dir}/out`;
  if (spec.kind === 'cover') return coverCommands(spec, dir);
  if (spec.kind === 'clips')
    return (spec.ranges ?? []).map((range, index) => {
      const output = `${out}/clip-${index + 1}.webm`;
      const crop = spec.crop916 ? ['-vf', CROP_916] : [];
      const cut = ['-ss', seconds(range.start), '-to', seconds(range.end)];
      return {
        output,
        args: [...INPUT, '-i', input, ...cut, ...crop, ...VP9, ...OPUS, '-y', output],
      };
    });
  if (spec.kind === 'frames')
    return (spec.at ?? []).map((at, index) => {
      const output = `${out}/frame-${index + 1}.jpg`;
      return {
        output,
        args: [
          ...INPUT,
          '-ss',
          seconds(at),
          '-i',
          input,
          '-frames:v',
          '1',
          '-q:v',
          '3',
          '-y',
          output,
        ],
      };
    });
  if (spec.kind === 'transcode') {
    const output = `${out}/video.webm`;
    return [{ output, args: [...INPUT, '-i', input, ...VP9, ...OPUS, '-y', output] }];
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

/** ffprobe's JSON (format duration, streams) as the facts a job result reports. */
export function parseProbe(text: string): Probe {
  const json = JSON.parse(text) as {
    format?: { duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number }[];
  };
  const streams = json.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const duration = Number(json.format?.duration);
  return {
    duration: Number.isFinite(duration) ? Math.round(duration * 1000) / 1000 : null,
    width: video?.width ?? null,
    height: video?.height ?? null,
    video: Boolean(video),
    audio: streams.some((stream) => stream.codec_type === 'audio'),
  };
}
