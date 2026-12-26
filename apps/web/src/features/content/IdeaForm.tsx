'use client';
// New idea (T-313): text, link, an asset file or voice note from the library, a brief, category,
// tags, priority and source. After saving, the API's duplicate candidates are shown with their score.
import type { Translate } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useState } from 'react';
import { submitIdea } from '../../app/(app)/content/ideas/actions.ts';
import { settled } from '../../lib/settled.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { assetProblemText } from './asset-problems.ts';
import type { Asset } from './asset-model.ts';
import type { Brand } from './brand-model.ts';
import {
  PRIORITIES,
  scorePercent,
  type Brief,
  type Idea,
  type IdeaDuplicate,
  type IdeaForm as Form,
} from './idea-model.ts';
import { TextArea } from './TextArea.tsx';
import { useT } from '../shell/LocaleProvider.tsx';

export interface IdeaFormProps {
  brands: Brand[];
  briefs: Brief[];
  assets: Asset[];
  onSaved: () => void;
}

const blank = (brandId: string): Form => ({
  brand_id: brandId,
  body: '',
  link: '',
  brief_id: '',
  asset_id: '',
  voice_asset_id: '',
  category: '',
  tags: '',
  priority: '3',
  source: '',
});

const choices = <T extends { id: string }>(
  items: T[],
  label: (item: T) => string,
  t: Translate,
) => [
  { value: '', label: t('idea.none') },
  ...items.map((item) => ({ value: item.id, label: label(item) })),
];

function Duplicates({ items }: { items: IdeaDuplicate[] }) {
  const t = useT();
  if (items.length === 0) return null;
  return (
    <div
      data-testid="idea-duplicates"
      className="rounded-control border border-line bg-surface p-3"
    >
      <p className="font-medium">{t('idea.duplicates')}</p>
      <ul className="list-disc ps-5">
        {items.map((item) => (
          <li key={item.id}>
            <span dir="auto">{item.body}</span>{' '}
            {t('idea.score', { percent: scorePercent(item.score) })}
          </li>
        ))}
      </ul>
    </div>
  );
}

function References(
  props: IdeaFormProps & { form: Form; set: (key: keyof Form, v: string) => void },
) {
  const t = useT();
  const { form, set } = props;
  const briefs = props.briefs.filter((brief) => brief.brand_id === form.brand_id);
  const files = props.assets.filter((asset) => asset.kind !== 'audio');
  const voices = props.assets.filter((asset) => asset.kind === 'audio');
  return (
    <>
      <SelectField
        label={t('idea.brief')}
        value={form.brief_id}
        options={choices(briefs, (brief) => brief.title, t)}
        onChange={(value) => set('brief_id', value)}
      />
      <SelectField
        label={t('idea.asset')}
        value={form.asset_id}
        options={choices(files, (asset) => asset.title, t)}
        onChange={(value) => set('asset_id', value)}
      />
      <SelectField
        label={t('idea.voice')}
        value={form.voice_asset_id}
        options={choices(voices, (asset) => asset.title, t)}
        onChange={(value) => set('voice_asset_id', value)}
      />
    </>
  );
}

function Details({ form, set }: { form: Form; set: (key: keyof Form, v: string) => void }) {
  const t = useT();
  return (
    <>
      <Input
        label={t('idea.link')}
        dir="ltr"
        type="url"
        maxLength={2000}
        value={form.link}
        onChange={(event) => set('link', event.target.value)}
      />
      <Input
        label={t('idea.category')}
        maxLength={100}
        value={form.category}
        onChange={(event) => set('category', event.target.value)}
      />
      <Input
        label={t('idea.tags')}
        hint={t('idea.tagsHint')}
        maxLength={1600}
        value={form.tags}
        onChange={(event) => set('tags', event.target.value)}
      />
    </>
  );
}

function Triage({ form, set }: { form: Form; set: (key: keyof Form, v: string) => void }) {
  const t = useT();
  return (
    <>
      <SelectField
        label={t('idea.priority')}
        value={form.priority}
        options={PRIORITIES.map((value) => ({
          value: String(value),
          label: t(`idea.priority.${value}`),
        }))}
        onChange={(value) => set('priority', value)}
      />
      <Input
        label={t('idea.source')}
        maxLength={200}
        value={form.source}
        onChange={(event) => set('source', event.target.value)}
      />
    </>
  );
}

function useIdeaForm(brandId: string, onSaved: () => void) {
  const t = useT();
  const [form, setForm] = useState(() => blank(brandId));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [duplicates, setDuplicates] = useState<IdeaDuplicate[]>([]);
  const set = (key: keyof Form, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));
  const save = async () => {
    setBusy(true);
    const outcome = await settled(submitIdea(form));
    setBusy(false);
    if (!outcome.ok) return setNotice(assetProblemText(outcome, t));
    const saved: Idea = outcome.value;
    setDuplicates(saved.duplicates ?? []);
    setNotice(t('idea.saved'));
    setForm(blank(form.brand_id));
    onSaved();
  };
  const pickBrand = (value: string) => setForm({ ...form, brand_id: value, brief_id: '' });
  return { form, set, pickBrand, busy, notice, duplicates, save };
}

interface FooterProps {
  busy: boolean;
  notice: string;
  duplicates: IdeaDuplicate[];
}

function Footer(props: FooterProps) {
  const t = useT();
  return (
    <div className="flex flex-col gap-2 md:col-span-2">
      <Button type="submit" disabled={props.busy}>
        {t('idea.submit')}
      </Button>
      <p role="status" aria-live="polite">
        {props.notice}
      </p>
      <Duplicates items={props.duplicates} />
    </div>
  );
}

export function IdeaForm(props: IdeaFormProps) {
  const t = useT();
  const { form, set, pickBrand, busy, notice, duplicates, save } = useIdeaForm(
    props.brands[0]?.id ?? '',
    props.onSaved,
  );
  return (
    <form
      aria-label={t('idea.new')}
      className="grid gap-3 rounded-control border border-line bg-surface p-4 md:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <SelectField
        label={t('idea.brand')}
        value={form.brand_id}
        options={props.brands.map((brand) => ({ value: brand.id, label: brand.name }))}
        onChange={pickBrand}
      />
      <TextArea
        label={t('idea.body')}
        required
        maxLength={5000}
        value={form.body}
        onChange={(value) => set('body', value)}
      />
      <Details form={form} set={set} />
      <Triage form={form} set={set} />
      <References {...props} form={form} set={set} />
      <Footer busy={busy || !form.body.trim()} notice={notice} duplicates={duplicates} />
    </form>
  );
}
