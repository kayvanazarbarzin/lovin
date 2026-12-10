'use client';
// Upload of one asset (T-314): the raw bytes go to the BFF relay with the file's media type and the
// CSRF token; unit, title, usage rights, licence expiry and tags travel in the query.
import { Button, Input, JalaliDatePicker } from '@lavin/ui';
import { useId, useState } from 'react';
import { SelectField } from '../shell/SelectField.tsx';
import { assetProblemText } from './asset-problems.ts';
import { ACCEPTED_ASSETS, mediaTypeOf, uploadQuery, type UploadFields } from './asset-model.ts';
import type { Brand } from './brand-model.ts';
import { useLocale, useT, useWeekStart } from '../shell/LocaleProvider.tsx';
import type { Translate } from '@lavin/i18n';

export interface AssetUploadFormProps {
  brands: Brand[];
  csrf: string;
  onUploaded: () => void;
}

async function send(file: File, query: string, csrf: string, t: Translate) {
  const type = mediaTypeOf(file.name);
  if (!type) return assetProblemText({ code: 'FILE_TYPE_NOT_ALLOWED' }, t);
  const response = await fetch(`/content/assets/upload?${query}`, {
    method: 'POST',
    headers: { 'content-type': type, 'x-csrf-token': csrf },
    body: file,
  }).catch(() => null);
  if (response?.status === 201) return null;
  const body = (await response?.json().catch(() => ({}))) as { code?: string } | undefined;
  return assetProblemText({ status: response?.status ?? 0, code: body?.code ?? '' }, t);
}

const EMPTY = { title: '', usageRights: '', licenceExpiresAt: null, tags: '' };

function useUpload(props: AssetUploadFormProps) {
  const t = useT();
  const [file, setFile] = useState<File | null>(null);
  const [unitId, setUnitId] = useState(props.brands[0]?.business_unit_id ?? '');
  const [fields, setFields] = useState<Omit<UploadFields, 'unitId' | 'fileName'>>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState({ text: '', failed: false });
  const ready = Boolean(file && unitId && fields.title.trim());
  const submit = async () => {
    if (!file || !ready) return;
    setBusy(true);
    const query = uploadQuery({ ...fields, unitId, fileName: file.name });
    const problem = await send(file, query, props.csrf, t);
    setBusy(false);
    setNotice({ text: problem ?? t('asset.uploaded'), failed: Boolean(problem) });
    if (problem) return;
    setFile(null);
    setFields(EMPTY);
    props.onUploaded();
  };
  const set = (change: Partial<typeof fields>) =>
    setFields((current) => ({ ...current, ...change }));
  return { file, setFile, unitId, setUnitId, fields, set, ready, busy, notice, submit };
}

function FileField(props: { chosen: boolean; onChoose: (file: File | null) => void }) {
  const t = useT();
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {t('asset.upload.file')}
      </label>
      <input
        key={props.chosen ? 'chosen' : 'empty'}
        id={id}
        type="file"
        accept={ACCEPTED_ASSETS}
        onChange={(event) => props.onChoose(event.target.files?.[0] ?? null)}
        className="text-sm text-ink file:me-3 file:rounded-control file:border file:border-line file:bg-subtle file:px-3 file:py-1"
      />
    </div>
  );
}

function MetaFields({ form }: { form: ReturnType<typeof useUpload> }) {
  const t = useT();
  const locale = useLocale();
  const weekStart = useWeekStart();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Input
        label={t('asset.usageRights')}
        value={form.fields.usageRights}
        maxLength={2000}
        onChange={(event) => form.set({ usageRights: event.target.value })}
      />
      <JalaliDatePicker
        label={t('asset.licenceExpiresAt')}
        value={form.fields.licenceExpiresAt ?? ''}
        onChange={(value) => form.set({ licenceExpiresAt: value })}
        locale={locale}
        weekStart={weekStart}
      />
      <Input
        label={t('asset.tags')}
        value={form.fields.tags}
        maxLength={600}
        onChange={(event) => form.set({ tags: event.target.value })}
      />
    </div>
  );
}

/** The file and its title (the file name without extension until a title is typed). */
function SourceFields({ form }: { form: ReturnType<typeof useUpload> }) {
  const t = useT();
  return (
    <>
      <FileField
        chosen={form.file !== null}
        onChoose={(chosen) => {
          form.setFile(chosen);
          if (chosen && !form.fields.title)
            form.set({ title: chosen.name.replace(/\.[^.]+$/u, '') });
        }}
      />
      <Input
        label={t('asset.name')}
        value={form.fields.title}
        maxLength={200}
        onChange={(event) => form.set({ title: event.target.value })}
      />
    </>
  );
}

export function AssetUploadForm(props: AssetUploadFormProps) {
  const t = useT();
  const form = useUpload(props);
  return (
    <form
      aria-label={t('asset.upload.title')}
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void form.submit();
      }}
    >
      <h2 className="font-semibold">{t('asset.upload.title')}</h2>
      <SelectField
        label={t('asset.upload.brand')}
        value={form.unitId}
        options={props.brands.map((brand) => ({
          value: brand.business_unit_id,
          label: brand.name,
        }))}
        onChange={form.setUnitId}
      />
      <SourceFields form={form} />
      <MetaFields form={form} />
      <p role="status" className={form.notice.failed ? 'text-danger-600' : 'text-success-600'}>
        {form.notice.text}
      </p>
      <div>
        <Button type="submit" disabled={form.busy || !form.ready}>
          {t('asset.upload.submit')}
        </Button>
      </div>
    </form>
  );
}
