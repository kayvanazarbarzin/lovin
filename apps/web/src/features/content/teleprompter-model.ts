// Teleprompter of a script draft (T-518, CNT-011): the draft's text blocks as lines to read, and how
// far the text scrolls — speed is in lines per second of the chosen font size, so a larger font
// does not make the reader rush.
import type { Block } from './draft-model.ts';

export const FONT = { min: 24, max: 96, step: 4, initial: 48 } as const;
export const SPEED = { min: 0, max: 3, step: 0.1, initial: 0.6 } as const;
const LINE_HEIGHT = 1.6;

/** The text of every block but images, each list item on its own line. */
export const scriptLines = (blocks: Block[]) =>
  blocks
    .filter((block) => block.type !== 'image')
    .flatMap((block) => block.text.split('\n'))
    .map((line) => line.trim())
    .filter(Boolean);

/** The scroll offset after `elapsedMs` at `speed` lines per second, never past `max`. */
export function nextOffset(
  offset: number,
  input: { speed: number; fontSize: number; elapsedMs: number; max: number },
) {
  const pixels = (input.speed * input.fontSize * LINE_HEIGHT * input.elapsedMs) / 1000;
  return Math.min(input.max, Math.max(0, offset + pixels));
}

export const lineHeight = LINE_HEIGHT;
