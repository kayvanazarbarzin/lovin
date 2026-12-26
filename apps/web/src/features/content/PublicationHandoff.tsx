'use client';
// A manual publish handoff (T-572, API from T-324): the export bundle — its text and rendered files —
// for the person who posts it by hand, the manual card where screenshots are attached, and for
// publishers the evidence form (an https link and/or one of the card's files). The API keeps the
// target open until evidence is stored; nothing here marks success by itself.
import { Button, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { recordEvidence } from '../../app/(app)/content/drafts/publication-actions.ts';
import { renderFileUrl } from '../../app/(app)/content/drafts/render-actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import {
  evidenceBody,
  evidenceFiles,
  PUBLICATION_PROBLEMS,
  type CardFile,
  type Publication,
} from './publication-model.ts';

export interface HandoffProps {
  publication: Publication;
  files: CardFile[];
  canPublish: boolean;
  onNotice: (text: string) => void;
}

function Bundle(props: HandoffProps) {
  const t = useT();
  const bundle = props.publication.bundle;
  if (!bundle) return null;
  const open = async (number: number) => {
    const outcome = await settled(renderFileUrl(bundle.render_id ?? '', number));
    if (!outcome.ok) return props.onNotice(t(problemKey(PUBLICATION_PROBLEMS, outcome)));
    window.open(outcome.value.url, '_blank', 'noopener');
  };
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium">{t('publication.bundle.text')}</span>
      <p
        dir="auto"
        className="whitespace-pre-wrap rounded-control border border-line bg-subtle p-3 text-sm"
      >
        {bundle.text}
      </p>
      {bundle.render_id && bundle.files.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {bundle.files.map((file) => (
            <Button key={file.number} variant="secondary" onClick={() => void open(file.number)}>
              {t('publication.bundle.file', { number: file.number })}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function FileSelect(props: { files: CardFile[]; value: string; onChange: (id: string) => void }) {
  const t = useT();
  const files = evidenceFiles(props.files);
  if (files.length === 0) return null;
  return (
    <SelectField
      label={t('publication.evidence.file')}
      value={props.value}
      options={[
        { value: '', label: t('publication.evidence.noFile') },
        ...files.map((file) => ({ value: file.id, label: file.file_name })),
      ]}
      onChange={props.onChange}
    />
  );
}

function EvidenceForm(props: HandoffProps) {
  const t = useT();
  const router = useRouter();
  const [url, setUrl] = useState('');
  const [fileId, setFileId] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const body = evidenceBody(url, fileId);
    if (!body.ok) return props.onNotice(t(problemKey(PUBLICATION_PROBLEMS, body)));
    setBusy(true);
    const outcome = await settled(recordEvidence(props.publication.id, body.value));
    setBusy(false);
    if (!outcome.ok) return props.onNotice(t(problemKey(PUBLICATION_PROBLEMS, outcome)));
    props.onNotice(t('publication.evidence.saved'));
    router.refresh();
  };
  return (
    <div className="flex flex-wrap items-end gap-3">
      <Input
        label={t('publication.evidence.link')}
        type="url"
        dir="ltr"
        value={url}
        onChange={(event) => setUrl(event.target.value)}
      />
      <FileSelect files={props.files} value={fileId} onChange={setFileId} />
      <Button disabled={busy} onClick={() => void submit()}>
        {t('publication.evidence.submit')}
      </Button>
    </div>
  );
}

export function PublicationHandoff(props: HandoffProps) {
  const t = useT();
  const taskId = props.publication.task_id;
  return (
    <div className="flex flex-col gap-3 border-s-2 border-line ps-3">
      <Bundle {...props} />
      {taskId ? (
        <a className="text-sm underline" href={`/tasks/${taskId}`}>
          {t('publication.card')}
        </a>
      ) : null}
      {props.canPublish ? <EvidenceForm {...props} /> : null}
    </div>
  );
}
