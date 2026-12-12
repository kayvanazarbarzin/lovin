// What a public landing page renders for search engines (T-512, MKT-010) — the same facts feed the
// public page (title, meta description, canonical, hreflang, JSON-LD) and the SEO audit, so the
// report describes exactly what visitors and crawlers get. Title = the landing's title, else the
// form's; description = the first paragraph; canonical = `<public base>/f/<code>`; the page is
// served in Persian (`lang="fa" dir="rtl"`), with `hreflang` fa and x-default; JSON-LD WebPage.
export interface SeoBlock {
  type: string;
  text: string;
}

export interface SeoInput {
  code: string;
  formTitle: string;
  landing: { title: string; blocks: SeoBlock[] } | null;
  /** Public base URL of the tenant (no trailing slash). */
  base: string;
}

const squash = (text: string) => text.replace(/\s+/gu, ' ').trim();

export function pageFacts(input: SeoInput) {
  const title = squash(input.landing?.title ?? input.formTitle);
  const paragraph = input.landing?.blocks.find((block) => block.type === 'paragraph');
  const description = paragraph ? squash(paragraph.text) : '';
  const canonical = `${input.base}/f/${input.code}`;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: title,
    ...(description ? { description } : {}),
    url: canonical,
    inLanguage: 'fa',
  };
  return {
    title,
    description,
    canonical,
    lang: 'fa' as const,
    dir: 'rtl' as const,
    hreflang: [
      { lang: 'fa', href: canonical },
      { lang: 'x-default', href: canonical },
    ],
    json_ld: jsonLd,
  };
}

export type PageFacts = ReturnType<typeof pageFacts>;

/** Length as a reader counts it: letters, not the zero-width non-joiner between them. */
export const visibleLength = (text: string) => [...text.replace(/‌/gu, '')].length;

/** Share of Latin letters among all letters (0 when there are none). */
export function latinShare(text: string) {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (!letters.length) return 0;
  return letters.filter((letter) => /\p{Script=Latin}/u.test(letter)).length / letters.length;
}

/** Link targets written in text blocks: absolute http(s) URLs and site paths `/f/…`, `/l/…`. */
export function linksOf(blocks: SeoBlock[]) {
  const links = new Set<string>();
  for (const block of blocks) {
    for (const match of block.text.matchAll(
      /https?:\/\/[^\s<>"'()]+|(?<![\w/])\/[fl]\/[0-9A-Za-z]+/gu,
    ))
      links.add(match[0].replace(/[.,;:!?،؛]+$/u, ''));
  }
  return [...links];
}
