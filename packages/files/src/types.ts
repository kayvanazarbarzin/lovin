// File types Lavin can accept. An admin picks the allowed subset (setting files.allowed_types); an
// upload is accepted only when its declared media type AND its content signature match one type.
export const FILE_TYPES = {
  pdf: { mime: 'application/pdf', matches: (body: Buffer) => starts(body, '%PDF-') },
  png: {
    mime: 'image/png',
    matches: (body: Buffer) => starts(body, '\x89PNG\r\n\x1a\n'),
  },
  jpeg: { mime: 'image/jpeg', matches: (body: Buffer) => starts(body, '\xff\xd8\xff') },
  webp: {
    mime: 'image/webp',
    matches: (body: Buffer) => starts(body, 'RIFF') && latin1(body, 8, 12) === 'WEBP',
  },
  txt: { mime: 'text/plain', matches: isText },
  csv: { mime: 'text/csv', matches: isText },
  docx: {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    matches: (body: Buffer) => isZipWith(body, 'word/'),
  },
  xlsx: {
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    matches: (body: Buffer) => isZipWith(body, 'xl/'),
  },
} as const;

export type FileType = keyof typeof FILE_TYPES;
export const FILE_TYPE_NAMES = Object.keys(FILE_TYPES) as [FileType, ...FileType[]];
export const FILE_MEDIA_TYPES = FILE_TYPE_NAMES.map((name) => FILE_TYPES[name].mime);

function latin1(body: Buffer, start: number, end: number) {
  return body.subarray(start, end).toString('latin1');
}

function starts(body: Buffer, prefix: string) {
  return latin1(body, 0, prefix.length) === prefix;
}

function isText(body: Buffer) {
  if (body.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(body);
    return true;
  } catch {
    return false;
  }
}

/** OOXML: a zip whose entry names include the part folder (names are stored uncompressed). */
function isZipWith(body: Buffer, folder: string) {
  return starts(body, 'PK\x03\x04') && body.includes(Buffer.from(folder, 'latin1'));
}

/** The type the upload is, or null when not allowed or the content does not match its label. */
export function detectFileType(
  body: Buffer,
  declaredMediaType: string,
  allowed: readonly FileType[],
): FileType | null {
  const media = declaredMediaType.split(';')[0]?.trim().toLowerCase() ?? '';
  const type = allowed.find((name) => FILE_TYPES[name].mime === media);
  return type && FILE_TYPES[type].matches(body) ? type : null;
}
