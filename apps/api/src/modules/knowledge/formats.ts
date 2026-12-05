// Accepted knowledge files and their plain text. Binary formats must match their content signature
// (@lavin/files); text formats must be valid UTF-8. No OCR (owner, 2026-12-05): a scanned PDF
// without a text layer fails with `no_text`.
import { FILE_TYPES } from '@lavin/files';
import mammoth from 'mammoth';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { KnowledgeType } from './schema.ts';

export const MEDIA_TYPES: Record<KnowledgeType, string> = {
  pdf: FILE_TYPES.pdf.mime,
  docx: FILE_TYPES.docx.mime,
  csv: 'text/csv',
  md: 'text/markdown',
  html: 'text/html',
};
const MAX_PDF_PAGES = 2_000;

export class UnreadableFile extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

function isUtf8Text(body: Buffer) {
  if (body.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(body);
    return true;
  } catch {
    return false;
  }
}

/** The knowledge type of an upload, or null when the label is unknown or the content disagrees. */
export function knowledgeType(body: Buffer, declared: string): KnowledgeType | null {
  const media = declared.split(';')[0]?.trim().toLowerCase() ?? '';
  const type = (Object.keys(MEDIA_TYPES) as KnowledgeType[]).find(
    (name) => MEDIA_TYPES[name] === media,
  );
  if (!type) return null;
  if (type === 'pdf' || type === 'docx') return FILE_TYPES[type].matches(body) ? type : null;
  return isUtf8Text(body) ? type : null;
}

async function pdfText(body: Buffer) {
  const data = new Uint8Array(body);
  const task = getDocument({ data, verbosity: 0 });
  const document = await task.promise;
  const pages: string[] = [];
  for (let number = 1; number <= Math.min(document.numPages, MAX_PDF_PAGES); number += 1) {
    const content = await (await document.getPage(number)).getTextContent();
    const parts = content.items.map((item) =>
      'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '',
    );
    pages.push(parts.join(''));
  }
  await task.destroy();
  return pages.join('\n\n');
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function htmlText(html: string) {
  return html
    .replace(/<(script|style|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, code: string) =>
      String.fromCodePoint(code[0] === 'x' ? parseInt(code.slice(1), 16) : Number(code)),
    )
    .replace(/&([a-z]+);/gi, (match, name: string) => ENTITIES[name.toLowerCase()] ?? match);
}

function markdownText(markdown: string) {
  return markdown
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_`~]{1,3}/g, '');
}

/** Each CSV row as one line, cells joined by « | » (quotes removed). */
function csvText(csv: string) {
  return csv
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/"/g, '')
        .split(/[,;\t]/)
        .map((cell) => cell.trim())
        .join(' | '),
    )
    .join('\n');
}

async function rawText(type: KnowledgeType, body: Buffer) {
  if (type === 'pdf')
    return pdfText(body).catch(() => Promise.reject(new UnreadableFile('unreadable_pdf')));
  if (type === 'docx') {
    const result = await mammoth.extractRawText({ buffer: body }).catch(() => null);
    if (!result) throw new UnreadableFile('unreadable_docx');
    return result.value;
  }
  const text = new TextDecoder('utf-8').decode(body);
  if (type === 'html') return htmlText(text);
  if (type === 'md') return markdownText(text);
  return csvText(text);
}

/** Plain text of a stored file; throws UnreadableFile with the reason when there is none. */
export async function extractText(type: KnowledgeType, body: Buffer): Promise<string> {
  const text = await rawText(type, body);
  if (!/[\p{L}\p{N}]/u.test(text)) throw new UnreadableFile('no_text');
  return text;
}
