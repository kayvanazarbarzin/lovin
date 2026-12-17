'use client';
// Video projects list (T-556): title, frame and last change of each project, linked to its
// editor; uploaders start a new one in a unit that has a brand and land in its editor.
import { formatDate } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createVideoProject } from '../../app/(app)/content/videos/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import type { Brand } from './brand-model.ts';
import { PRESET_NAMES, PRESETS, type Preset, type VideoSummary } from './video-model.ts';

const HEADINGS = ['video.name', 'video.preset', 'video.updated'] as const;
const PROBLEMS = { UNKNOWN_BUSINESS_UNIT: 'video.problem.unit' } as const;

function Table(props: { projects: VideoSummary[] }) {
  const t = useT();
  const locale = useLocale();
  if (props.projects.length === 0) return <p>{t('video.empty')}</p>;
  return (
    <table className="w-full text-start text-sm">
      <caption className="sr-only">{t('video.listCaption')}</caption>
      <thead>
        <tr>
          {HEADINGS.map((key) => (
            <th key={key} scope="col" className="p-2 text-start font-semibold">
              {t(key)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {props.projects.map((item) => (
          <tr key={item.id} className="border-t border-line">
            <td className="p-2">
              <Link className="underline" href={`/content/videos/${item.id}`}>
                {item.title}
              </Link>
            </td>
            <td className="p-2">{t(PRESET_NAMES[item.preset])}</td>
            <td className="p-2">
              {formatDate(new Date(item.updated_at), { locale, withTime: true })}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function useCreateForm(brands: Brand[]) {
  const t = useT();
  const router = useRouter();
  const [unitId, setUnitId] = useState(brands[0]?.business_unit_id ?? '');
  const [title, setTitle] = useState('');
  const [preset, setPreset] = useState<Preset>('9:16');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const submit = async () => {
    setBusy(true);
    setNotice('');
    const outcome = await createVideoProject({ business_unit_id: unitId, title, preset });
    if (outcome.ok) return router.push(`/content/videos/${outcome.value.id}`);
    setBusy(false);
    setNotice(t(problemKey(PROBLEMS, outcome)));
  };
  return { unitId, setUnitId, title, setTitle, preset, setPreset, busy, notice, submit };
}

function CreateFields(props: { form: ReturnType<typeof useCreateForm>; brands: Brand[] }) {
  const t = useT();
  const { form } = props;
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Input
        label={t('video.name')}
        value={form.title}
        maxLength={200}
        onChange={(event) => form.setTitle(event.target.value)}
      />
      <SelectField
        label={t('video.preset')}
        value={form.preset}
        options={PRESETS.map((value) => ({ value, label: t(PRESET_NAMES[value]) }))}
        onChange={(value) => form.setPreset(value as Preset)}
      />
      <SelectField
        label={t('video.unit')}
        value={form.unitId}
        options={props.brands.map((brand) => ({
          value: brand.business_unit_id,
          label: brand.name,
        }))}
        onChange={form.setUnitId}
      />
    </div>
  );
}

function CreateForm(props: { brands: Brand[] }) {
  const t = useT();
  const form = useCreateForm(props.brands);
  if (props.brands.length === 0) return <p>{t('video.noUnit')}</p>;
  return (
    <form
      aria-label={t('video.create')}
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void form.submit();
      }}
    >
      <CreateFields form={form} brands={props.brands} />
      <Button type="submit" disabled={form.busy || !form.title.trim() || !form.unitId}>
        {t('video.create')}
      </Button>
      <p role="status" aria-live="polite">
        {form.notice}
      </p>
    </form>
  );
}

export function VideoProjectsView(props: {
  projects: VideoSummary[];
  brands: Brand[];
  canEdit: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      {props.canEdit ? <CreateForm brands={props.brands} /> : null}
      <Table projects={props.projects} />
    </div>
  );
}
