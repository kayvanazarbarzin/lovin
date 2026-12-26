'use client';
// Creative briefs (T-313): a new-brief form for holders of `content.draft.create` (goal, audience,
// channel, format, time budget, constraints, sources) and the list of briefs in the caller's scope.
import { formatDate } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { submitBrief } from '../../app/(app)/content/briefs/actions.ts';
import { settled } from '../../lib/settled.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { assetProblemText } from './asset-problems.ts';
import type { Brand } from './brand-model.ts';
import type { Brief, BriefForm as Form } from './idea-model.ts';
import { TextArea } from './TextArea.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

export interface BriefsViewProps {
  briefs: Brief[];
  brands: Brand[];
  canCreate: boolean;
}

const blank = (brandId: string): Form => ({
  brand_id: brandId,
  title: '',
  goal: '',
  audience: '',
  channel: '',
  format: '',
  time_budget_hours: '',
  constraints: '',
  sources: '',
});

type Setter = (key: keyof Form, value: string) => void;

type Props = { form: Form; set: Setter };

function Line({
  form,
  set,
  name,
  max,
}: Props & { name: 'title' | 'channel' | 'format'; max: number }) {
  const t = useT();
  return (
    <Input
      label={t(name === 'title' ? 'brief.title.field' : `brief.${name}`)}
      maxLength={max}
      required={name === 'title'}
      value={form[name]}
      onChange={(event) => set(name, event.target.value)}
    />
  );
}

function Area({
  form,
  set,
  name,
  max,
}: Props & { name: 'goal' | 'audience' | 'constraints'; max: number }) {
  const t = useT();
  return (
    <TextArea
      label={t(`brief.${name}`)}
      maxLength={max}
      value={form[name]}
      onChange={(v) => set(name, v)}
    />
  );
}

function Fields({ form, set }: Props) {
  const t = useT();
  const line = (name: 'title' | 'channel' | 'format', max: number) => (
    <Line form={form} set={set} name={name} max={max} />
  );
  const area = (name: 'goal' | 'audience' | 'constraints', max: number) => (
    <Area form={form} set={set} name={name} max={max} />
  );
  return (
    <>
      {line('title', 200)}
      {area('goal', 2000)}
      {area('audience', 2000)}
      {line('channel', 100)}
      {line('format', 100)}
      <Input
        label={t('brief.timeBudget')}
        type="number"
        min={1}
        max={10_000}
        dir="ltr"
        value={form.time_budget_hours}
        onChange={(event) => set('time_budget_hours', event.target.value)}
      />
      {area('constraints', 4000)}
      <TextArea
        label={t('brief.sources')}
        hint={t('brief.sourcesHint')}
        maxLength={8000}
        value={form.sources}
        onChange={(value) => set('sources', value)}
      />
    </>
  );
}

function useBriefForm(brandId: string, onSaved: () => void) {
  const t = useT();
  const [form, setForm] = useState(() => blank(brandId));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const set: Setter = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const save = async () => {
    setBusy(true);
    const outcome = await settled(submitBrief(form));
    setBusy(false);
    if (!outcome.ok) return setNotice(assetProblemText(outcome, t));
    setNotice(t('brief.saved'));
    setForm(blank(form.brand_id));
    onSaved();
  };
  return { form, set, busy, notice, save };
}

function NewBrief({ brands, onSaved }: { brands: Brand[]; onSaved: () => void }) {
  const t = useT();
  const { form, set, busy, notice, save } = useBriefForm(brands[0]?.id ?? '', onSaved);
  return (
    <form
      aria-label={t('brief.new')}
      className="grid gap-3 rounded-control border border-line bg-surface p-4 md:grid-cols-2"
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
      <Fields form={form} set={set} />
      <div className="flex flex-col gap-2 md:col-span-2">
        <Button type="submit" disabled={busy}>
          {t('brief.submit')}
        </Button>
        <p role="status" aria-live="polite">
          {notice}
        </p>
      </div>
    </form>
  );
}

function BriefItem({ brief, brand }: { brief: Brief; brand: string }) {
  const t = useT();
  const locale = useLocale();
  const facts = [brief.channel, brief.format].filter(Boolean).join(' · ');
  return (
    <li data-testid="brief-item" className="rounded-control border border-line bg-surface p-3">
      <p className="font-semibold" dir="auto">
        {brief.title}
      </p>
      <p className="text-sm text-muted">
        {brand} · {formatDate(new Date(brief.created_at), { locale })}
        {facts ? ` · ${facts}` : ''}
        {brief.time_budget_hours
          ? ` · ${t('brief.hours', { hours: brief.time_budget_hours })}`
          : ''}
      </p>
      {brief.goal ? <p dir="auto">{brief.goal}</p> : null}
    </li>
  );
}

export function BriefsView(props: BriefsViewProps) {
  const t = useT();
  const router = useRouter();
  const names = new Map(props.brands.map((brand) => [brand.id, brand.name]));
  return (
    <div className="flex flex-col gap-4">
      {props.canCreate && props.brands.length > 0 ? (
        <NewBrief brands={props.brands} onSaved={() => router.refresh()} />
      ) : null}
      {props.briefs.length === 0 ? (
        <p>{t('brief.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('brief.title')}>
          {props.briefs.map((brief) => (
            <BriefItem key={brief.id} brief={brief} brand={names.get(brief.brand_id) ?? ''} />
          ))}
        </ul>
      )}
    </div>
  );
}
