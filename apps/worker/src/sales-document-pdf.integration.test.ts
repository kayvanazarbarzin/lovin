import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import { salesDocumentPdf } from './sales-document-pdf.ts';

it('embeds Vazirmatn and preserves Persian reading order in the printed PDF', async () => {
  const title = 'پیشنهاد فروش';
  const paragraph = 'این قرارداد برای بررسی مشتری آماده است.';
  const bytes = await salesDocumentPdf({ title, date: '۱۴۰۵', paragraphs: [paragraph] });
  expect(bytes.toString('latin1')).toContain('Vazirmatn');
  expect(bytes.includes(Buffer.from('/FontFile2'))).toBe(true);
  const task = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: false });
  try {
    const page = await (await task.promise).getPage(1);
    const content = await page.getTextContent();
    const text = content.items.flatMap((item) => ('str' in item ? [item.str] : [])).join(' ');
    expect(text.replace(/\s+/gu, ' ').trim()).toBe([title, '۱۴۰۵', paragraph].join(' '));
  } finally {
    await task.destroy();
  }
});
