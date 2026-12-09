// Text helpers shared by the image and page renderers (T-317).
import type { RenderBlock } from '@lavin/api';

const STRONG_RTL = /[֐-ࣿיִ-﷿ﹰ-ﻼ]/u;
const STRONG_LTR = /[A-Za-zÀ-ɏ]/u;

/** The first strong letter decides an `auto` block, as `dir="auto"` does in a browser. */
export function directionOf(block: Pick<RenderBlock, 'dir' | 'text'>): 'rtl' | 'ltr' {
  if (block.dir !== 'auto') return block.dir;
  for (const letter of block.text) {
    if (STRONG_RTL.test(letter)) return 'rtl';
    if (STRONG_LTR.test(letter)) return 'ltr';
  }
  return 'rtl';
}

export const escapeHtml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
