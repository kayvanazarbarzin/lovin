// Subtitles of a transcript (T-518, CNT-011): SRT and WebVTT with Persian line rules. A cue has at
// most two lines of at most 42 characters, broken between words; a longer segment becomes several
// cues that share its time span in proportion to their text. Every line of a Persian or Arabic
// transcript (and a line that starts with a right-to-left letter in any other) starts and ends with
// RLM (U+200F), so players keep its punctuation and Latin words in reading order. Text is escaped
// for the format: WebVTT reads `<`, `&` and `-->` as markup, SRT ends a cue's times at `-->`.
export interface Segment {
  start: number;
  end: number;
  text: string;
}

export interface Cue {
  start: number;
  end: number;
  lines: string[];
}

export const MAX_LINE = 42;
export const MAX_LINES = 2;
const RLM = '\u200F';
const RTL_LETTER = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/u;
const RTL_LANGUAGES = new Set(['fa', 'ar']);
const round = (seconds: number) => Math.round(seconds * 1000) / 1000;

/** Words packed into lines of at most MAX_LINE characters (a longer word stands on its own). */
export function wrap(text: string): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/u).filter(Boolean)) {
    if (line && line.length + 1 + word.length > MAX_LINE) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

function segmentCues(segment: Segment): Cue[] {
  const lines = wrap(segment.text);
  const groups: string[][] = [];
  for (let index = 0; index < lines.length; index += MAX_LINES)
    groups.push(lines.slice(index, index + MAX_LINES));
  const total = lines.join('').length || 1;
  let start = segment.start;
  let used = 0;
  return groups.map((group, index) => {
    used += group.join('').length;
    const last = index === groups.length - 1;
    const end = last
      ? segment.end
      : round(segment.start + ((segment.end - segment.start) * used) / total);
    const cue = { start, end, lines: group };
    start = end;
    return cue;
  });
}

export const cuesOf = (segments: Segment[]): Cue[] => segments.flatMap(segmentCues);

/** Persian and Arabic transcripts read right to left whatever a line starts with. */
export const isRtlLanguage = (language: string) => RTL_LANGUAGES.has(language);

/** RLM around a line of a right-to-left transcript, or one whose first letter is right-to-left. */
export function marked(line: string, language: string) {
  const first = /\p{L}/u.exec(line)?.[0] ?? '';
  const rtl = isRtlLanguage(language) || RTL_LETTER.test(first);
  return rtl ? `${RLM}${line}${RLM}` : line;
}

function stamp(seconds: number, separator: ',' | '.') {
  const ms = Math.round(seconds * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  const clock = `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}`;
  return `${clock}:${pad(Math.floor(ms / 1000) % 60)}${separator}${String(ms % 1000).padStart(3, '0')}`;
}

type Format = 'srt' | 'vtt';
const ESCAPE: Record<Format, (line: string) => string> = {
  srt: (line) => line.replaceAll('-->', '→'),
  vtt: (line) => line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
};

function cueText(cue: Cue, format: Format, language: string) {
  const separator = format === 'srt' ? ',' : '.';
  const lines = cue.lines.map((line) => marked(ESCAPE[format](line), language));
  return `${stamp(cue.start, separator)} --> ${stamp(cue.end, separator)}\n${lines.join('\n')}\n`;
}

export const toSrt = (segments: Segment[], language: string) =>
  cuesOf(segments)
    .map((cue, index) => `${index + 1}\n${cueText(cue, 'srt', language)}`)
    .join('\n');

export const toVtt = (segments: Segment[], language: string) =>
  ['WEBVTT\n', ...cuesOf(segments).map((cue) => cueText(cue, 'vtt', language))].join('\n');
