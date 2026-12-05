// Small real files for knowledge ingestion tests: a one-page PDF with a text layer (built-in
// Helvetica, so Latin text) and a DOCX written as an uncompressed zip.
import { crc32 } from 'node:zlib';

/** A valid PDF whose page shows `text` (ASCII only: built-in font). */
export function samplePdf(text: string): Buffer {
  const escaped = text.replace(/[\\()]/g, (character) => `\\${character}`);
  const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

function header(signature: number, fields: number[], sizes: number[]) {
  const buffer = Buffer.alloc(4 + sizes.reduce((sum, size) => sum + size, 0));
  buffer.writeUInt32LE(signature, 0);
  let offset = 4;
  fields.forEach((value, index) => {
    const size = sizes[index] ?? 2;
    if (size === 4) buffer.writeUInt32LE(value, offset);
    else buffer.writeUInt16LE(value, offset);
    offset += size;
  });
  return buffer;
}

/** A zip with stored (uncompressed) entries. */
function storedZip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const crc = crc32(data);
    const common = [0x0800, 0, 0, 0x21, crc, data.length, data.length, nameBytes.length];
    const local = header(0x04034b50, [20, ...common, 0], [2, 2, 2, 2, 2, 4, 4, 4, 2, 2]);
    locals.push(local, nameBytes, data);
    const central = header(
      0x02014b50,
      [20, 20, ...common, 0, 0, 0, 0, 0, offset],
      [2, 2, 2, 2, 2, 2, 4, 4, 4, 2, 2, 2, 2, 2, 4, 4],
    );
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const count = Object.keys(entries).length;
  const end = header(
    0x06054b50,
    [0, 0, count, count, directory.length, offset, 0],
    [2, 2, 2, 2, 4, 4, 2],
  );
  return Buffer.concat([...locals, directory, end]);
}

/** A minimal Word document with one paragraph per entry of `paragraphs`. */
export function sampleDocx(paragraphs: string[]): Buffer {
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const body = paragraphs
    .map((text) => `<w:p><w:r><w:t>${escape(text)}</w:t></w:r></w:p>`)
    .join('');
  return storedZip({
    '[Content_Types].xml':
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels':
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml':
      '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body>${body}</w:body></w:document>`,
  });
}
