// PII redaction of call transcripts (T-522, CTI-008, ADR-010 §5), run on every version before it is
// stored: speech-to-text output and a person's corrections alike. A run of at least seven digits
// (Persian, Arabic or Latin; between them up to three spaces of any kind, a dash, a dot, or a comma
// followed by a space as speech to text writes pauses; an optional `+` or a word-initial `IR` in
// front) becomes `[#]`: phone, national ID, card, account and IBAN numbers all have seven or more.
// Thousands separators without a space (۲۵۰٬۰۰۰) and slashes (dates) do not join digits.
// A run may continue across segments (speech to text often splits a card number), so the segments
// are searched as one text. E-mail addresses become `[@]`. Numbers spoken as words are not found.
export interface TextSegment {
  text: string;
}

export const NUMBER_MARK = '[#]';
export const EMAIL_MARK = '[@]';
const MIN_DIGITS = 7;
const SEPARATOR = '(?:[\\s\\u200C]{1,3}|[\\-\\u2010-\\u2015.]|[,\\u060C]\\s{1,2})';
const NUMBER = new RegExp(`(?:(?<![\\p{L}\\p{N}.@_-])IR ?)?\\+?\\d(?:${SEPARATOR}?\\d)*`, 'giu');
// Parts bounded (RFC 5321 lengths) so a long word without `@` costs linear time.
const EMAIL = /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,8}/gu;

interface Span {
  start: number;
  end: number;
  mark: string;
}

/** Persian and Arabic digits as Latin ones, one character for one, so offsets stay the same. */
function latinDigits(text: string) {
  return text.replace(/[\u06F0-\u06F9\u0660-\u0669]/gu, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code - (code >= 0x06f0 ? 0x06f0 : 0x0660));
  });
}

function spansOf(text: string): Span[] {
  const latin = latinDigits(text);
  const found: Span[] = [];
  const emails = latin.includes('@') ? latin.matchAll(EMAIL) : [];
  for (const match of emails)
    found.push({ start: match.index, end: match.index + match[0].length, mark: EMAIL_MARK });
  for (const match of latin.matchAll(NUMBER)) {
    if ((match[0].match(/\d/gu)?.length ?? 0) < MIN_DIGITS) continue;
    found.push({ start: match.index, end: match.index + match[0].length, mark: NUMBER_MARK });
  }
  found.sort((a, b) => a.start - b.start);
  // Overlapping finds are merged, never dropped: no part of either stays readable.
  const spans: Span[] = [];
  for (const span of found) {
    const last = spans.at(-1);
    if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
    else spans.push({ ...span });
  }
  return spans;
}

/** The segments with PII replaced, and how many runs were replaced. */
export function redactSegments<T extends TextSegment>(segments: T[]) {
  const joined = segments.map((segment) => segment.text).join(' ');
  const spans = spansOf(joined);
  let from = 0;
  const redacted = segments.map((segment) => {
    const to = from + segment.text.length;
    let text = '';
    let at = from;
    for (const span of spans) {
      if (span.end <= from || span.start >= to) continue;
      text += joined.slice(at, Math.max(span.start, from)) + span.mark;
      at = Math.min(span.end, to);
    }
    const result = { ...segment, text: (text + joined.slice(at, to)).trim() };
    from = to + 1;
    return result;
  });
  return { segments: redacted, count: spans.length };
}
