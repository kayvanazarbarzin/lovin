'use client';
// Content drafts list (T-315): a new-draft form (brand, format, title) for holders of
// `content.draft.create`, which opens the editor, and the drafts in the caller's view scope.
import { formatDate } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createDraft } from '../../app/(app)/content/drafts/actions.ts';
import { settled } from '../../lib/settled.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import type { Brand } from './brand-model.ts';
import { FORMATS, type Draft } from './draft-model.ts';
import { draftProblemText } from './draft-problems.ts';

export interface DraftsViewProps {
  drafts: Draft[];
  brands: Brand[];
  canCreate: boolean;
}

function useNewDraft(brandId: string) {
  const t = useT();
  const router = useRouter();
  const [form, setForm] = useState({ brand_id: brandId, format: 'caption', title: '' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const set = (key: keyof typeof form, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));
  const save = async () => {
    setBusy(true);
    const outcome = await settled(createDraft(form));
    setBusy(false);
    if (!outcome.ok) return setNotice(draftProblemText(outcome, t));
    router.push(`/content/drafts/${outcome.value.id}`);
  };
  return { form, set, busy, notice, save };
}

function Submit({ busy, notice }: { busy: boolean; notice: string }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-2 md:col-span-3">
      <Button type="submit" disabled={busy}>
        {t('draft.create')}
      </Button>
      <p role="status" aria-live="polite">
        {notice}
      </p>
    </div>
  );
}

function NewDraft({ brands }: { brands: Brand[] }) {
  const t = useT();
  const { form, set, busy, notice, save } = useNewDraft(brands[0]?.id ?? '');
  return (
    <form
      aria-label={t('draft.new')}
      className="grid gap-3 rounded-control border border-line bg-surface p-4 md:grid-cols-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <SelectField
        label={t('idea.brand')}
        value={form.brand_id}
        options={brands.map((brand) => ({ value: brand.id, label: brand.name }))}
        onChange={(value) => set('brand_id', value)}
      />
      <SelectField
        label={t('draft.format')}
        value={form.format}
        options={FORMATS.map((format) => ({ value: format, label: t(`draft.formats.${format}`) }))}
        onChange={(value) => set('format', value)}
      />
      <Input
        label={t('draft.titleField')}
        required
        maxLength={200}
        dir="auto"
        value={form.title}
        onChange={(event) => set('title', event.target.value)}
      />
      <Submit busy={busy} notice={notice} />
    </form>
  );
}

function DraftItem({ draft, brand }: { draft: Draft; brand: string }) {
  const t = useT();
  const locale = useLocale();
  return (
    <li data-testid="draft-item" className="rounded-control border border-line bg-surface p-3">
      <a href={`/content/drafts/${draft.id}`} className="font-semibold underline" dir="auto">
        {draft.title}
      </a>
      <p className="text-sm text-muted">
        {brand} · {t(`draft.formats.${draft.format}`)} ·{' '}
        {t('draft.versionNumber', { version: draft.current_version })} ·{' '}
        {formatDate(new Date(draft.updated_at), { locale })}
      </p>
    </li>
  );
}

export function DraftsView(props: DraftsViewProps) {
  const t = useT();
  const names = new Map(props.brands.map((brand) => [brand.id, brand.name]));
  return (
    <div className="flex flex-col gap-4">
      {props.canCreate && props.brands.length > 0 ? <NewDraft brands={props.brands} /> : null}
      {props.drafts.length === 0 ? (
        <p>{t('draft.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('draft.list')}>
          {props.drafts.map((draft) => (
            <DraftItem key={draft.id} draft={draft} brand={names.get(draft.brand_id) ?? ''} />
          ))}
        </ul>
      )}
    </div>
  );
}
