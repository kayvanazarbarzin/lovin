import { describe, expect, it } from 'vitest';
import { composeCommand, composeGraph, type ComposeSpec } from './compose.ts';

const spec: ComposeSpec = {
  kind: 'compose',
  width: 360,
  height: 640,
  duration: 11,
  layers: [
    { file: 'src-1', still: false, start: 0, in: 0, length: 6, crossfade: 0 },
    { file: 'src-2', still: false, start: 5, in: 10, length: 6, crossfade: 1 },
    { file: 'card-3.png', still: true, start: 1, in: 0, length: 3, crossfade: 0 },
  ],
  audio: [
    { file: 'src-3', start: 0, in: 0, length: 11, gain_db: -12, fade_in: 0, fade_out: 1 },
    { file: 'src-2', start: 5, in: 10, length: 6, gain_db: 0, fade_in: 1, fade_out: 0 },
  ],
};

describe('composeGraph', () => {
  it('lays each layer over the ones before it, a crossfade as an alpha fade-in at its start', () => {
    const graph = composeGraph(spec).split(';');
    expect(graph[0]).toBe('color=c=black:s=360x640:r=30:d=11.000[base]');
    expect(graph).toContain('[base][l0]overlay=eof_action=pass[o0]');
    expect(graph).toContain('[o0][l1]overlay=eof_action=pass[o1]');
    expect(graph).toContain('[o1][l2]overlay=eof_action=pass[o2]');
    expect(graph).toContain('[o2]format=yuv420p[v]');
    const second = graph.find((part) => part.startsWith('[1:v]')) as string;
    expect(second).toContain('scale=360:640:force_original_aspect_ratio=increase,crop=360:640');
    expect(second).toContain('fade=t=in:st=0:d=1.000:alpha=1');
    expect(second.endsWith('setpts=PTS+5.000/TB[l1]')).toBe(true);
    expect(graph.find((part) => part.startsWith('[0:v]'))).not.toContain('fade=');
    const card = graph.find((part) => part.startsWith('[2:v]')) as string;
    expect(
      card.startsWith('[2:v]loop=loop=-1:size=1:start=0,setpts=N/30/TB,trim=duration=3.000,'),
    ).toBe(true);
  });

  it('sets gain, fades and start of each sound and mixes them over silence of the full length', () => {
    const graph = composeGraph(spec).split(';');
    const music = graph.find((part) => part.startsWith('[3:a]')) as string;
    expect(music).toContain('volume=-12dB');
    expect(music).toContain('afade=t=out:st=10.000:d=1.000');
    expect(music).not.toContain('adelay');
    const clip = graph.find((part) => part.startsWith('[4:a]')) as string;
    expect(clip).toContain('afade=t=in:st=0:d=1.000');
    expect(clip).toContain('adelay=5000:all=1');
    expect(clip).not.toContain('volume');
    expect(graph).toContain('anullsrc=r=48000:cl=stereo,atrim=end=11.000[silence]');
    expect(graph.at(-1)).toBe('[silence][a0][a1]amix=inputs=3:duration=first:normalize=0[a]');
  });

  it('gives a timeline without sound a silent track', () => {
    const graph = composeGraph({ ...spec, audio: [] }).split(';');
    expect(graph.at(-1)).toBe('anullsrc=r=48000:cl=stereo,atrim=end=11.000[a]');
  });
});

describe('composeCommand', () => {
  it('opens only job files, clips from their in point and stills looped, cut to the length', () => {
    const { args, output } = composeCommand(spec, '/jobs/x');
    expect(output).toBe('/jobs/x/out/video.webm');
    const inputs = args.flatMap((arg, index) => (arg === '-i' ? [args[index + 1]] : []));
    expect(inputs).toEqual([
      '/jobs/x/src-1',
      '/jobs/x/src-2',
      '/jobs/x/card-3.png',
      '/jobs/x/src-3',
      '/jobs/x/src-2',
    ]);
    expect(args.filter((arg) => arg === '-protocol_whitelist')).toHaveLength(5);
    const card = args.indexOf('/jobs/x/card-3.png');
    expect(args.slice(card - 3, card)).toEqual(['-protocol_whitelist', 'file', '-i']);
    const second = args.indexOf('/jobs/x/src-2');
    expect(args.slice(second - 5, second)).toEqual(['-ss', '10.000', '-t', '6.000', '-i']);
    const map = args.indexOf('-map');
    expect(args.slice(map, map + 6)).toEqual(['-map', '[v]', '-map', '[a]', '-t', '11.000']);
    expect(args).toContain('libvpx-vp9');
    expect(args).toContain('libopus');
  });
});
