// sitemap.xml of the public landing pages (T-513, MKT-010; sitemaps.org protocol 0.9): one
// `urlset` of `<loc>` (the canonical address) and `<lastmod>` (W3C datetime) per page; above
// 50 000 addresses a `sitemapindex` names `sitemap.xml?page=1…n`, each an urlset of at most 50 000.
export interface SitemapEntry {
  loc: string;
  lastmod: Date;
}

const NS = 'http://www.sitemaps.org/schemas/sitemap/0.9';
export const MAX_URLS = 50_000;

const escape = (text: string) =>
  text
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&apos;');

const lastmod = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/u, '+00:00');

function urlset(entries: SitemapEntry[]) {
  const urls = entries.map(
    (entry) =>
      `<url><loc>${escape(entry.loc)}</loc><lastmod>${lastmod(entry.lastmod)}</lastmod></url>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="${NS}">${urls.join('')}</urlset>\n`;
}

/** The sitemap document asked for: `page` null = the only urlset or the index; else one chunk. */
export function sitemapDocument(input: {
  entries: SitemapEntry[];
  base: string;
  page: number | null;
  maxUrls?: number;
}) {
  const max = input.maxUrls ?? MAX_URLS;
  const pages = Math.max(1, Math.ceil(input.entries.length / max));
  if (input.page !== null) {
    if (input.page < 1 || input.page > pages) return null;
    return urlset(input.entries.slice((input.page - 1) * max, input.page * max));
  }
  if (pages === 1) return urlset(input.entries);
  const newest = new Date(Math.max(...input.entries.map((entry) => entry.lastmod.getTime())));
  const maps = Array.from(
    { length: pages },
    (_, index) =>
      `<sitemap><loc>${escape(`${input.base}/sitemap.xml?page=${index + 1}`)}</loc>` +
      `<lastmod>${lastmod(newest)}</lastmod></sitemap>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="${NS}">${maps.join('')}</sitemapindex>\n`;
}
