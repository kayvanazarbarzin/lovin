'use client';
// Upload of one knowledge file (T-310): the raw bytes go to the BFF relay with the file's media
// type and the CSRF token; title, classification and access scope travel in the query.
import { Button, Input } from '@lavin/ui';
import { useId, useState } from 'react';
import { problemText } from '../ai/problems.ts';
import { SelectField } from '../shell/SelectField.tsx';
import {
  ACCEPTED_FILES,
  CLASSIFICATIONS,
  mediaTypeOf,
  uploadQuery,
  type AclChoice,
  type Classification,
} from './knowledge-model.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import type { Translate } from '@lavin/i18n';

export interface UploadFormProps {
  csrf: string;
  teamIds: string[];
  onUploaded: () => void;
}

async function send(file: File, query: string, csrf: string, t: Translate) {
  const type = mediaTypeOf(file.name);
  if (!type) return problemText({ code: 'FILE_TYPE_NOT_ALLOWED' }, t);
  const response = await fetch(`/knowledge/upload?${query}`, {
    method: 'POST',
    headers: { 'content-type': type, 'x-csrf-token': csrf },
    body: file,
  }).catch(() => null);
  if (response?.status === 201) return null;
  const body = (await response?.json().catch(() => ({}))) as { code?: string } | undefined;
  return problemText({ status: response?.status ?? 0, code: body?.code ?? '' }, t);
}

function useUpload(props: UploadFormProps) {
  const t = useT();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [classification, setClassification] = useState<Classification>('internal');
  const [acl, setAcl] = useState<AclChoice>('tenant');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState({ text: '', failed: false });
  const submit = async () => {
    if (!file || !title.trim()) return;
    setBusy(true);
    const query = uploadQuery({ title, classification, acl, teamIds: props.teamIds });
    const problem = await send(file, query, props.csrf, t);
    setBusy(false);
    setNotice({ text: problem ?? t('knowledge.uploaded'), failed: Boolean(problem) });
    if (problem) return;
    setFile(null);
    setTitle('');
    props.onUploaded();
  };
  const fields = { file, title, classification, acl, setTitle, setClassification, setAcl };
  return { ...fields, setFile, busy, notice, submit };
}

function FileField(props: { chosen: boolean; onChoose: (file: File | null) => void }) {
  const t = useT();
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {t('knowledge.upload.file')}
      </label>
      <input
        key={props.chosen ? 'chosen' : 'empty'}
        id={id}
        type="file"
        accept={ACCEPTED_FILES}
        onChange={(event) => props.onChoose(event.target.files?.[0] ?? null)}
        className="text-sm text-ink file:me-3 file:rounded-control file:border file:border-line file:bg-subtle file:px-3 file:py-1"
      />
    </div>
  );
}

export function UploadForm(props: UploadFormProps) {
  const t = useT();
  const form = useUpload(props);
  return (
    <form
      aria-label={t('knowledge.upload.title')}
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void form.submit();
      }}
    >
      <h2 className="font-semibold">{t('knowledge.upload.title')}</h2>
      <FileField
        chosen={form.file !== null}
        onChoose={(chosen) => {
          form.setFile(chosen);
          if (chosen && !form.title) form.setTitle(chosen.name.replace(/\.[^.]+$/u, ''));
        }}
      />
      <Input
        label={t('knowledge.upload.name')}
        value={form.title}
        maxLength={300}
        onChange={(event) => form.setTitle(event.target.value)}
      />
      <ScopeFields form={form} hasTeams={props.teamIds.length > 0} />
      <p role="status" className={form.notice.failed ? 'text-danger-600' : 'text-success-600'}>
        {form.notice.text}
      </p>
      <div>
        <Button type="submit" disabled={form.busy || !form.file || !form.title.trim()}>
          {t('knowledge.upload.submit')}
        </Button>
      </div>
    </form>
  );
}

function ScopeFields({
  form,
  hasTeams,
}: {
  form: ReturnType<typeof useUpload>;
  hasTeams: boolean;
}) {
  const t = useT();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <SelectField
        label={t('knowledge.classification')}
        value={form.classification}
        options={CLASSIFICATIONS.map((value) => ({
          value,
          label: t(`knowledge.classification.${value}`),
        }))}
        onChange={(value) => form.setClassification(value as Classification)}
      />
      <SelectField
        label={t('knowledge.acl')}
        value={form.acl}
        options={[
          { value: 'tenant', label: t('knowledge.acl.tenant') },
          { value: 'team', label: t('knowledge.acl.team'), disabled: !hasTeams },
        ]}
        onChange={(value) => form.setAcl(value as AclChoice)}
      />
    </div>
  );
}
