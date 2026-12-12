// Keyword → page mapping (T-513, MKT-010). A keyword mapped to two or more public pages warns of
// cannibalisation on each of them; a page whose title or text names another page's keyword and
// does not link to it gets an internal-link suggestion (anchor = the keyword). Keywords compare
// Persian-normalized, lower-case, with single spaces.
import { normalizePersian } from '@lavin/i18n';
import type { ContentPage } from './seo.ts';
import { linksOf } from './seo-page.ts';

export const normalizeKeyword = (text: string) =>
  normalizePersian(text).replace(/\s+/gu, ' ').trim().toLowerCase();

export interface KeywordRow {
  lead_form_id: string;
  keyword: string;
}

/** Codes of the public pages a page links to (`/f/<code>`, relative or absolute). */
const linkedCodes = (page: ContentPage) =>
  new Set(
    linksOf(page.blocks).flatMap((link) => {
      const match = /\/f\/([0-9A-Za-z]+)$/u.exec(link);
      return match?.[1] ? [match[1]] : [];
    }),
  );

export function keywordAnalysis(pages: ContentPage[], rows: KeywordRow[]) {
  const byPage = new Map<string, string[]>();
  const byKeyword = new Map<string, string[]>();
  for (const row of rows) {
    byPage.set(row.lead_form_id, [...(byPage.get(row.lead_form_id) ?? []), row.keyword]);
    byKeyword.set(row.keyword, [...(byKeyword.get(row.keyword) ?? []), row.lead_form_id]);
  }
  const urlOf = new Map(pages.map((page) => [page.id, page.facts.canonical]));
  return pages.map((page) => {
    const text = normalizeKeyword([page.facts.title, ...page.blocks.map((b) => b.text)].join(' '));
    const linked = linkedCodes(page);
    const keywords = (byPage.get(page.id) ?? []).sort();
    const warnings = keywords.flatMap((keyword) => {
      const others = (byKeyword.get(keyword) ?? []).filter((id) => id !== page.id);
      return others.length ? [{ keyword, urls: others.map((id) => urlOf.get(id) ?? id) }] : [];
    });
    const suggestions = pages.flatMap((other) => {
      if (other.id === page.id || linked.has(other.code)) return [];
      const keyword = (byPage.get(other.id) ?? []).sort().find((item) => text.includes(item));
      return keyword ? [{ keyword, url: other.facts.canonical }] : [];
    });
    return { lead_form_id: page.id, url: page.facts.canonical, keywords, warnings, suggestions };
  });
}
