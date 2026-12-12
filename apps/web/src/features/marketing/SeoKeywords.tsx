'use client';
// Keywords of one public page (T-513): editors set them (comma- or line-separated); the page shows
// a cannibalisation warning when another page has the same keyword and suggests links to pages
// whose keyword this page names without linking to them.
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { saveSeoKeywords } from '../../app/(app)/marketing/seo/actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { TextAreaField } from '../shell/TextAreaField.tsx';
import { FormShell, useAction } from './FormShell.tsx';

export interface KeywordMapping {
  lead_form_id: string;
  keywords: string[];
  warnings: { keyword: string; urls: string[] }[];
  suggestions: { keyword: string; url: string }[];
}

export function SeoKeywordNotes({ mapping }: { mapping: KeywordMapping }) {
  const t = useT();
  return (
    <ul className="ms-5 list-disc text-sm">
      {mapping.warnings.map((item) => (
        <li key={`w-${item.keyword}`} className="font-semibold">
          {t('seo.keyword.cannibal', { keyword: item.keyword, urls: item.urls.join('، ') })}
        </li>
      ))}
      {mapping.suggestions.map((item) => (
        <li key={`s-${item.url}`}>
          {t('seo.keyword.suggest', { keyword: item.keyword, url: item.url })}
        </li>
      ))}
    </ul>
  );
}

export function SeoKeywordForm({ mapping, title }: { mapping: KeywordMapping; title: string }) {
  const t = useT();
  const router = useRouter();
  const action = useAction();
  const [text, setText] = useState(mapping.keywords.join('، '));
  const save = () =>
    void action.run(
      () => saveSeoKeywords(mapping.lead_form_id, text),
      () => router.refresh(),
    );
  return (
    <FormShell
      label={t('seo.keyword.form', { title })}
      submit={t('seo.keyword.save')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={save}
      inline
    >
      <TextAreaField
        label={t('seo.keyword.label')}
        value={text}
        onChange={setText}
        rows={2}
        maxLength={2500}
      />
    </FormShell>
  );
}
