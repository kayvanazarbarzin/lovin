// Public landing page of a lead form (T-321, ADR-008 option C): the approved version of the
// campaign's `landing` draft (text blocks, each with its own direction) and the form below it.
// No sign-in; the root layout is Persian/RTL for visitors. Title, meta description, canonical,
// hreflang and JSON-LD come from the API's `seo` facts, the ones its SEO audit checks (T-512).
import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { LeadFormView } from '../../../features/marketing/LeadFormView.tsx';
import {
  utmOf,
  type LandingBlock,
  type PublicLeadForm,
} from '../../../features/marketing/lead-form-model.ts';
import { publicApi } from '../../../lib/public-api.ts';

export const dynamic = 'force-dynamic';

const CODE = /^[0-9A-Za-z]{10}$/u;

interface Props {
  params: Promise<{ code: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * One API call per page view, shared by the metadata and the page (each counts on the limit). Null
 * is a form nobody knows; an API that is away or busy is an error page, not "not found" (T-623).
 */
const loadForm = cache(async (code: string): Promise<PublicLeadForm | null> => {
  if (!CODE.test(code)) return null;
  const response = await publicApi(`/marketing/forms/${code}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`lead form: the API answered ${response.status}`);
  return (await response.json()) as PublicLeadForm;
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const form = await loadForm((await params).code);
  if (!form) return {};
  const seo = form.seo;
  if (!seo) return { title: form.landing?.title ?? form.title };
  return {
    title: seo.title,
    ...(seo.description ? { description: seo.description } : {}),
    alternates: {
      canonical: seo.canonical,
      languages: Object.fromEntries(seo.hreflang.map((item) => [item.lang, item.href])),
    },
  };
}

/** schema.org data as script text (React writes it raw); `<` is escaped so it never closes the tag. */
const jsonLd = (data: Record<string, unknown>) => JSON.stringify(data).replace(/</gu, '\\u003c');

function Block({ block }: { block: LandingBlock }) {
  const dir = block.dir === 'rtl' || block.dir === 'ltr' ? block.dir : 'auto';
  if (block.type === 'heading') return <h2 dir={dir}>{block.text}</h2>;
  if (block.type === 'list')
    return (
      <ul dir={dir} className="list-disc ps-6">
        {block.text.split('\n').map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    );
  if (block.type === 'quote')
    return (
      <blockquote dir={dir} className="border-s-4 border-line ps-4 text-muted">
        {block.text}
      </blockquote>
    );
  const strong = block.type === 'cta' ? 'font-semibold' : '';
  return (
    <p dir={dir} className={`whitespace-pre-line ${strong}`}>
      {block.text}
    </p>
  );
}

export default async function LeadFormPage({ params, searchParams }: Props) {
  const { code } = await params;
  const form = await loadForm(code);
  if (!form) notFound();
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-6 p-6">
      {form.seo ? <script type="application/ld+json">{jsonLd(form.seo.json_ld)}</script> : null}
      {form.landing ? (
        <article className="flex flex-col gap-3">
          <h1>{form.landing.title}</h1>
          {form.landing.blocks.map((block, index) => (
            <Block key={index} block={block} />
          ))}
        </article>
      ) : (
        <h1>{form.title}</h1>
      )}
      <LeadFormView
        code={code}
        idempotencyKey={randomUUID()}
        utm={utmOf(await searchParams)}
        form={form}
      />
    </main>
  );
}
