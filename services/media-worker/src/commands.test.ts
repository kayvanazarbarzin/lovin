import { describe, expect, it } from 'vitest';
import { commandsOf, parseProbe } from './commands.ts';

describe('media job commands', () => {
  it('cuts clips by time range with an optional 9:16 crop, file protocol only', () => {
    const [first, second] = commandsOf(
      {
        kind: 'clips',
        ranges: [
          { start: 0, end: 10 },
          { start: 20.5, end: 35 },
        ],
        crop916: true,
      },
      '/jobs/a',
    );
    expect(first?.output).toBe('/jobs/a/out/clip-1.webm');
    expect(first?.args).toEqual(
      expect.arrayContaining(['-protocol_whitelist', 'file', '-ss', '0.000', '-to', '10.000']),
    );
    expect(first?.args).toContain('/jobs/a/input');
    expect(second?.args).toEqual(
      expect.arrayContaining([
        '-ss',
        '20.500',
        '-to',
        '35.000',
        '-vf',
        'crop=trunc(ih*9/16/2)*2:ih',
      ]),
    );
    const plain = commandsOf({ kind: 'clips', ranges: [{ start: 0, end: 1 }] }, 'd');
    expect(plain[0]?.args).not.toContain('-vf');
  });

  it('extracts frames and transcodes', () => {
    expect(commandsOf({ kind: 'frames', at: [1, 2] }, 'd').map((c) => c.output)).toEqual([
      'd/out/frame-1.jpg',
      'd/out/frame-2.jpg',
    ]);
    expect(commandsOf({ kind: 'transcode' }, 'd')[0]?.args).toEqual(
      expect.arrayContaining(['-c:v', 'libvpx-vp9', '-c:a', 'libopus']),
    );
    expect(commandsOf({ kind: 'probe' }, 'd')).toEqual([]);
  });

  it("lays each size's overlay on the cropped background frame", () => {
    const [story] = commandsOf(
      {
        kind: 'cover',
        frame: 12,
        sizes: [{ name: 'story', width: 1080, height: 1920, overlay: 'overlay-story.png' }],
      },
      '/jobs/c',
    );
    expect(story?.output).toBe('/jobs/c/out/cover-story.png');
    expect(story?.args).toEqual(
      expect.arrayContaining([
        '-ss',
        '12.000',
        '/jobs/c/input',
        '/jobs/c/overlay-story.png',
        '-frames:v',
        '1',
      ]),
    );
    expect(story?.args.join(' ')).toContain(
      'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920',
    );
  });

  it('reads ffprobe output', () => {
    const text = JSON.stringify({
      format: { duration: '10.0410' },
      streams: [{ codec_type: 'video', width: 202, height: 360 }, { codec_type: 'audio' }],
    });
    expect(parseProbe(text)).toEqual({
      duration: 10.041,
      width: 202,
      height: 360,
      video: true,
      audio: true,
    });
    expect(parseProbe('{}')).toEqual({
      duration: null,
      width: null,
      height: null,
      video: false,
      audio: false,
    });
  });
});
