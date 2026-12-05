// Splits normalized text into retrieval chunks: whole paragraphs up to MAX_CHARS, long paragraphs
// cut at sentence or word ends, with a short overlap so a fact split across chunks stays findable.
import { normalizePersian } from '@lavin/i18n';

const MAX_CHARS = 1_200;
const OVERLAP = 150;
export const MAX_CHUNKS = 2_000;

function cleaned(text: string) {
  return normalizePersian(text)
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Cuts one long paragraph at the last sentence end (or space) before the limit. */
function pieces(paragraph: string): string[] {
  const parts: string[] = [];
  let rest = paragraph;
  while (rest.length > MAX_CHARS) {
    const window = rest.slice(0, MAX_CHARS);
    const end = Math.max(window.search(/[.!?؟。][^.!?؟。]*$/) + 1, window.lastIndexOf(' '));
    const cut = end > MAX_CHARS / 2 ? end : MAX_CHARS;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(Math.max(cut - OVERLAP, 1)).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export function chunkText(text: string): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const paragraph of cleaned(text)
    .split(/\n{2,}/)
    .flatMap(pieces)) {
    if (current && current.length + paragraph.length + 2 > MAX_CHARS) {
      chunks.push(current);
      current = '';
    }
    current = current ? `${current}\n\n${paragraph}` : paragraph;
  }
  if (current) chunks.push(current);
  return chunks.slice(0, MAX_CHUNKS);
}
