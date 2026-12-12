// SEO audit rules (T-512, MKT-010) over the public pages' facts (seo-page.ts). Lengths are counted
// as a Persian reader sees them (without ZWNJ): title 15–60, meta description 70–160. Each
// finding has a code (the web shows its fix hint by that code), a severity and, where useful, a
// number. Internal links are links to the public base host or site paths: `/f/<code>` must be a
// public page and `/l/<code>` an existing short link, any other path of the site is not public;
// links elsewhere are not checked. A page that no other public page links to is an orphan.
import { normalizePersian } from '@lavin/i18n';
import { latinShare, linksOf, visibleLength, type PageFacts, type SeoBlock } from './seo-page.ts';

export type Severity = 'error' | 'warning' | 'notice';

export interface Finding {
  code: string;
  severity: Severity;
  value?: number;
}

export interface AuditPage {
  id: string;
  code: string;
  facts: PageFacts;
  blocks: SeoBlock[];
}

export interface Site {
  base: string;
  shortLinks: Set<string>;
}

const RANK: Record<Severity, number> = { error: 0, warning: 1, notice: 2 };
const titleKey = (title: string) => normalizePersian(title).trim().toLowerCase();

function lengthFindings(facts: PageFacts): Finding[] {
  const found: Finding[] = [];
  const title = visibleLength(facts.title);
  if (!title) found.push({ code: 'title_missing', severity: 'error' });
  else if (title < 15) found.push({ code: 'title_short', severity: 'warning', value: title });
  else if (title > 60) found.push({ code: 'title_long', severity: 'warning', value: title });
  const description = visibleLength(facts.description);
  if (!description) found.push({ code: 'description_missing', severity: 'warning' });
  else if (description < 70)
    found.push({ code: 'description_short', severity: 'warning', value: description });
  else if (description > 160)
    found.push({ code: 'description_long', severity: 'warning', value: description });
  return found;
}

function markupFindings(facts: PageFacts): Finding[] {
  const found: Finding[] = [];
  if (!/^https?:\/\/[^/]+\/f\/[0-9A-Za-z]+$/u.test(facts.canonical))
    found.push({ code: 'canonical_invalid', severity: 'error' });
  else if (facts.canonical.startsWith('http://'))
    found.push({ code: 'canonical_insecure', severity: 'warning' });
  const ld = facts.json_ld;
  const validLd =
    ld['@context'] === 'https://schema.org' &&
    ld['@type'] === 'WebPage' &&
    Boolean(ld.name) &&
    ld.url === facts.canonical &&
    ld.inLanguage === facts.lang;
  if (!validLd) found.push({ code: 'json_ld_invalid', severity: 'error' });
  const hreflang = facts.hreflang.some((item) => item.lang === facts.lang);
  if (!hreflang) found.push({ code: 'hreflang_missing', severity: 'warning' });
  return found;
}

function contentFindings(page: AuditPage): Finding[] {
  const found: Finding[] = [];
  const text = [page.facts.title, ...page.blocks.map((block) => block.text)].join(' ');
  if (latinShare(text) > 0.5) found.push({ code: 'lang_mismatch', severity: 'warning' });
  const missingAlt = page.blocks.filter((block) => block.type === 'image' && !block.text.trim());
  if (missingAlt.length)
    found.push({ code: 'image_alt_missing', severity: 'warning', value: missingAlt.length });
  return found;
}

/** The site path of an internal link, or null for a link elsewhere. */
function internalPath(link: string, site: Site) {
  if (link.startsWith('/')) return link;
  const url = URL.parse(link);
  if (!url) return null;
  return url.origin === new URL(site.base).origin ? url.pathname.replace(/\/+$/u, '') : null;
}

function linkTargets(page: AuditPage, site: Site, codes: Set<string>) {
  const pages: string[] = [];
  let broken = 0;
  for (const link of linksOf(page.blocks)) {
    const path = internalPath(link, site);
    if (path === null) continue;
    const [, kind, code] = /^\/([fl])\/([0-9A-Za-z]+)$/u.exec(path) ?? [];
    if (kind === 'f' && code && codes.has(code)) {
      if (code !== page.code) pages.push(code);
    } else if (!(kind === 'l' && code && site.shortLinks.has(code))) broken += 1;
  }
  return { pages, broken };
}

/** Findings per page id, most severe first. */
export function auditPages(pages: AuditPage[], site: Site) {
  const codes = new Set(pages.map((page) => page.code));
  const titles = new Map<string, number>();
  for (const page of pages) {
    const key = titleKey(page.facts.title);
    titles.set(key, (titles.get(key) ?? 0) + 1);
  }
  const targets = new Map(pages.map((page) => [page.id, linkTargets(page, site, codes)]));
  const linked = new Set([...targets.values()].flatMap((target) => target.pages));
  const result = new Map<string, Finding[]>();
  for (const page of pages) {
    const found = [...lengthFindings(page.facts), ...markupFindings(page.facts)];
    const same = (titles.get(titleKey(page.facts.title)) ?? 1) - 1;
    if (page.facts.title && same)
      found.push({ code: 'title_duplicate', severity: 'error', value: same });
    found.push(...contentFindings(page));
    const broken = targets.get(page.id)?.broken ?? 0;
    if (broken) found.push({ code: 'link_broken', severity: 'error', value: broken });
    if (pages.length > 1 && !linked.has(page.code))
      found.push({ code: 'page_orphan', severity: 'notice' });
    result.set(
      page.id,
      found.sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.code.localeCompare(b.code)),
    );
  }
  return result;
}
