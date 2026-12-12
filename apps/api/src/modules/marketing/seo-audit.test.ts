import { describe, expect, it } from 'vitest';
import { auditPages, type AuditPage } from './seo-audit.ts';
import { latinShare, linksOf, pageFacts, visibleLength, type SeoBlock } from './seo-page.ts';

const base = 'https://shop.example.ir';
const site = { base, shortLinks: new Set(['Short123']) };
const good = 'ثبت‌نام در جشنوارهٔ نوروزی فروشگاه';
const paragraph =
  'تا پایان اسفند با ثبت‌نام در این صفحه کد تخفیف ویژهٔ جشنواره را دریافت کنید و از ارسال رایگان بهره ببرید.';
const page = (code: string, title: string, blocks: SeoBlock[], baseUrl = base): AuditPage => ({
  id: code,
  code,
  facts: pageFacts({ code, formTitle: 'فرم', landing: { title, blocks }, base: baseUrl }),
  blocks,
});
const codes = (pages: AuditPage[]) =>
  Object.fromEntries(
    [...auditPages(pages, site)].map(([id, found]) => [id, found.map((item) => item.code)]),
  );

describe('SEO page facts', () => {
  it('counts Persian text without ZWNJ and finds links', () => {
    expect(visibleLength('می‌خواهم')).toBe(7);
    expect(latinShare('Hello سلام')).toBeCloseTo(5 / 9);
    expect(
      linksOf([
        { type: 'paragraph', text: 'ببینید /f/AAAAAAAAAA و https://x.ir/a، نیز /l/Short123.' },
      ]),
    ).toEqual(['/f/AAAAAAAAAA', 'https://x.ir/a', '/l/Short123']);
  });

  it('builds the canonical, hreflang and JSON-LD of a page', () => {
    const facts = pageFacts({ code: 'AAAAAAAAAA', formTitle: 'فرم', landing: null, base });
    expect(facts).toMatchObject({
      title: 'فرم',
      description: '',
      canonical: `${base}/f/AAAAAAAAAA`,
      lang: 'fa',
      json_ld: { '@type': 'WebPage', url: `${base}/f/AAAAAAAAAA`, inLanguage: 'fa' },
    });
  });
});

describe('SEO audit rules', () => {
  it('lists exactly the seeded faults', () => {
    const ok = page('AAAAAAAAAA', good, [
      { type: 'paragraph', text: `${paragraph} صفحهٔ دیگر: /f/BBBBBBBBBB` },
    ]);
    const links = `/f/ZZZZZZZZZZ و ${base}/crm و /l/Short123 و /f/AAAAAAAAAA`;
    const faulty = page('BBBBBBBBBB', 'کوتاه', [
      { type: 'paragraph', text: 'کوتاه.' },
      {
        type: 'paragraph',
        text: `پیوندها: ${links} برای دیدن جزئیات بیشتر دربارهٔ جشنواره و شرایط ارسال کالا به همهٔ شهرهای کشور`,
      },
      { type: 'image', text: '' },
      { type: 'image', text: 'تصویر کالا' },
    ]);
    const twin = page('CCCCCCCCCC', good, [{ type: 'paragraph', text: paragraph }], 'http://x.ir');
    expect(codes([ok, faulty, twin])).toEqual({
      AAAAAAAAAA: ['title_duplicate'],
      BBBBBBBBBB: ['link_broken', 'description_short', 'image_alt_missing', 'title_short'],
      CCCCCCCCCC: ['title_duplicate', 'canonical_insecure', 'page_orphan'],
    });
    const found = auditPages([ok, faulty, twin], site).get('BBBBBBBBBB') ?? [];
    expect(found.find((item) => item.code === 'link_broken')?.value).toBe(2);
    expect(found.find((item) => item.code === 'image_alt_missing')?.value).toBe(1);
  });

  it('flags long, missing and Latin copy', () => {
    const long = page('DDDDDDDDDD', 'ع'.repeat(61), [{ type: 'paragraph', text: 'د'.repeat(161) }]);
    const latin = page('EEEEEEEEEE', 'Spring sale for all members', []);
    expect(codes([long])).toEqual({ DDDDDDDDDD: ['description_long', 'title_long'] });
    expect(codes([latin])).toEqual({ EEEEEEEEEE: ['description_missing', 'lang_mismatch'] });
  });
});
