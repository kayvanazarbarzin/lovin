import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

export interface DocumentPage {
  title: string;
  date: string;
  paragraphs: string[];
}

const fontFile = new URL('../../../packages/ui/src/fonts/Vazirmatn-Regular.ttf', import.meta.url);

function escaped(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export async function salesDocumentPdf(document: DocumentPage) {
  const font = await readFile(fontFile, 'base64');
  const html = `<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:">
    <style>
      @font-face { font-family: Vazirmatn; src: url(data:font/ttf;base64,${font}); font-weight: 400 }
      @page { size: A4; margin: 20mm }
      body { font: 12pt/1.8 Vazirmatn; overflow-wrap: anywhere }
      h1 { font-size: 20pt; font-weight: 400 } p { white-space: pre-wrap }
    </style><body><h1>${escaped(document.title)}</h1><time>${escaped(document.date)}</time>
    ${document.paragraphs.map((p) => `<p>${escaped(p)}</p>`).join('')}</body></html>`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ offline: true });
    await page.setContent(html);
    await page.evaluate('document.fonts.ready');
    return await page.pdf({ preferCSSPageSize: true, tagged: true });
  } finally {
    await browser.close();
  }
}
