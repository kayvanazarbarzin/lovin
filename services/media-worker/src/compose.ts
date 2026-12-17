// The FFmpeg command of a video project render (T-555, ADR-013 §2): one filter graph over files of
// the job directory. A black canvas of the frame's size lasts the timeline's length. Each visual
// layer — a clip from its in point, or a still (an image, or a text card PNG drawn by the Lavin
// worker) whose first frame the graph repeats, since no demuxer loops PNG, JPEG, WebP and GIF
// alike — is scaled to cover the frame, centre-cropped, given its crossfade as an alpha
// fade-in, moved to its start and laid over everything before it, so a crossfading item fades in
// over the one it follows; outside its time the canvas below shows through. Audio entries are cut,
// set to their gain, faded, delayed to their start and mixed without normalisation over silence of
// the timeline's length. The output is WebM (VP9 + Opus) of exactly that length.
import { OPUS, VP9, type Command } from './commands.ts';

export interface ComposeLayer {
  file: string;
  /** An image or text card (looped), else a clip read from `in`. */
  still: boolean;
  start: number;
  in: number;
  length: number;
  crossfade: number;
}

export interface ComposeAudio {
  file: string;
  start: number;
  in: number;
  length: number;
  gain_db: number;
  fade_in: number;
  fade_out: number;
}

export interface ComposeSpec {
  kind: 'compose';
  width: number;
  height: number;
  duration: number;
  layers: ComposeLayer[];
  audio: ComposeAudio[];
}

const FPS = 30;
const seconds = (value: number) => value.toFixed(3);
const FILE_ONLY = ['-protocol_whitelist', 'file'];

function layerInput(layer: ComposeLayer, dir: string) {
  const timing = layer.still ? [] : ['-ss', seconds(layer.in), '-t', seconds(layer.length)];
  return [...FILE_ONLY, ...timing, '-i', `${dir}/${layer.file}`];
}

const audioInput = (sound: ComposeAudio, dir: string) => [
  ...FILE_ONLY,
  ...['-ss', seconds(sound.in), '-t', seconds(sound.length)],
  ...['-i', `${dir}/${sound.file}`],
];

function layerFilter(spec: ComposeSpec, layer: ComposeLayer, input: number) {
  const { width: w, height: h } = spec;
  const repeated = [
    'loop=loop=-1:size=1:start=0',
    `setpts=N/${FPS}/TB`,
    `trim=duration=${seconds(layer.length)}`,
  ];
  const steps = [
    ...(layer.still ? repeated : ['setpts=PTS-STARTPTS']),
    `fps=${FPS}`,
    `scale=${w}:${h}:force_original_aspect_ratio=increase`,
    `crop=${w}:${h}`,
    'setsar=1',
    'format=yuva420p',
    ...(layer.crossfade > 0 ? [`fade=t=in:st=0:d=${seconds(layer.crossfade)}:alpha=1`] : []),
    `setpts=PTS+${seconds(layer.start)}/TB`,
  ];
  return `[${input}:v]${steps.join(',')}[l${input}]`;
}

function audioFilter(sound: ComposeAudio, input: number, index: number) {
  const fadeOut = sound.length - sound.fade_out;
  const steps = [
    'asetpts=PTS-STARTPTS',
    'aresample=48000',
    'aformat=sample_fmts=fltp:channel_layouts=stereo',
    ...(sound.gain_db !== 0 ? [`volume=${sound.gain_db}dB`] : []),
    ...(sound.fade_in > 0 ? [`afade=t=in:st=0:d=${seconds(sound.fade_in)}`] : []),
    ...(sound.fade_out > 0
      ? [`afade=t=out:st=${seconds(fadeOut)}:d=${seconds(sound.fade_out)}`]
      : []),
    ...(sound.start > 0 ? [`adelay=${Math.round(sound.start * 1000)}:all=1`] : []),
  ];
  return `[${input}:a]${steps.join(',')}[a${index}]`;
}

/** The filter graph: `[v]` and `[a]` of the timeline's length. */
export function composeGraph(spec: ComposeSpec): string {
  const { width: w, height: h, duration } = spec;
  const graph = [`color=c=black:s=${w}x${h}:r=${FPS}:d=${seconds(duration)}[base]`];
  let below = 'base';
  spec.layers.forEach((layer, index) => {
    graph.push(layerFilter(spec, layer, index));
    graph.push(`[${below}][l${index}]overlay=eof_action=pass[o${index}]`);
    below = `o${index}`;
  });
  graph.push(`[${below}]format=yuv420p[v]`);
  const silence = `anullsrc=r=48000:cl=stereo,atrim=end=${seconds(duration)}`;
  if (spec.audio.length === 0) return [...graph, `${silence}[a]`].join(';');
  spec.audio.forEach((sound, index) =>
    graph.push(audioFilter(sound, spec.layers.length + index, index)),
  );
  const mixed = spec.audio.map((_, index) => `[a${index}]`).join('');
  const mix = `amix=inputs=${spec.audio.length + 1}:duration=first:normalize=0`;
  return [...graph, `${silence}[silence]`, `[silence]${mixed}${mix}[a]`].join(';');
}

/** The one command of a render; inputs are the layers' files, then the audio entries' files. */
export function composeCommand(spec: ComposeSpec, dir: string): Command {
  const output = `${dir}/out/video.webm`;
  const inputs = [
    ...spec.layers.flatMap((layer) => layerInput(layer, dir)),
    ...spec.audio.flatMap((sound) => audioInput(sound, dir)),
  ];
  const map = ['-map', '[v]', '-map', '[a]', '-t', seconds(spec.duration)];
  return {
    output,
    args: [
      ...['-nostdin', '-hide_banner', '-loglevel', 'error'],
      ...inputs,
      ...['-filter_complex', composeGraph(spec), ...map, ...VP9, ...OPUS, '-y', output],
    ],
  };
}
