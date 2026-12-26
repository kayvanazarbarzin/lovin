'use client';
// Attachments of the task page (T-569): name, size, type and scan state; a download goes through
// a short-lived signed link the API gives after authz (only for scanned-clean files, or unscanned
// ones while antivirus is off). An upload posts the raw file to the BFF relay with the CSRF token.
import { formatDate, type Translate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { attachmentLink } from '../../app/(app)/tasks/[id]/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import {
  ACCEPTED_ATTACHMENTS,
  attachmentType,
  fileSize,
  nameOf,
  TASK_PROBLEMS,
  type Attachment,
  type Person,
} from './task-model.ts';

async function upload(taskId: string, file: File, csrf: string, t: Translate) {
  const type = attachmentType(file.name);
  if (!type) return t('knowledge.problem.type');
  const query = new URLSearchParams({ file_name: file.name }).toString();
  const response = await fetch(`/tasks/${taskId}/attachments?${query}`, {
    method: 'POST',
    headers: { 'content-type': type, 'x-csrf-token': csrf },
    body: file,
  }).catch(() => null);
  if (response?.status === 201) return null;
  const body = (await response?.json().catch(() => ({}))) as { code?: string } | undefined;
  return t(problemKey(TASK_PROBLEMS, { status: response?.status ?? 0, code: body?.code ?? '' }));
}

function Row(props: {
  taskId: string;
  item: Attachment;
  people: Person[];
  onProblem: (text: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const { item } = props;
  const size = fileSize(item.size_bytes, locale);
  const open = async () => {
    const outcome = await settled(attachmentLink({ taskId: props.taskId, attachmentId: item.id }));
    if (outcome.ok) window.location.assign(outcome.value.url);
    else props.onProblem(t(problemKey(TASK_PROBLEMS, outcome)));
  };
  return (
    <li className="flex flex-wrap items-center gap-3 text-sm">
      <bdi className="font-medium">{item.file_name}</bdi>
      <span className="text-muted">{t(size.key, { value: size.value })}</span>
      <span className="text-muted">{t(`tasks.attachment.scan.${item.scan_status}`)}</span>
      <bdi className="text-muted">{nameOf(props.people, item.uploaded_by) ?? ''}</bdi>
      <time className="text-muted" dateTime={item.created_at}>
        {formatDate(new Date(item.created_at), { locale })}
      </time>
      <Button type="button" variant="secondary" size="sm" onClick={() => void open()}>
        {t('tasks.attachments.download', { name: item.file_name })}
      </Button>
    </li>
  );
}

interface UploadProps {
  taskId: string;
  csrf: string;
  onDone: (text: string, failed: boolean) => void;
}

function useUpload(props: UploadProps) {
  const t = useT();
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!file) return;
    setBusy(true);
    const problem = await upload(props.taskId, file, props.csrf, t);
    setBusy(false);
    props.onDone(problem ?? t('tasks.attachments.uploaded'), Boolean(problem));
    if (problem) return;
    setFile(null);
    router.refresh();
  };
  return { file, setFile, busy, submit };
}

function UploadForm(props: UploadProps) {
  const t = useT();
  const id = useId();
  const { file, setFile, busy, submit } = useUpload(props);
  return (
    <form
      aria-label={t('tasks.attachments.upload')}
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-sm font-medium text-ink">
          {t('tasks.attachments.file')}
        </label>
        <input
          key={file ? 'chosen' : 'empty'}
          id={id}
          type="file"
          accept={ACCEPTED_ATTACHMENTS}
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          className="text-sm text-ink file:me-3 file:rounded-control file:border file:border-line file:bg-subtle file:px-3 file:py-1"
        />
      </div>
      <Button type="submit" disabled={busy || !file}>
        {t('tasks.attachments.upload')}
      </Button>
    </form>
  );
}

export function TaskAttachments(props: {
  taskId: string;
  items: Attachment[];
  people: Person[];
  canEdit: boolean;
  csrf: string;
}) {
  const t = useT();
  const [notice, setNotice] = useState({ text: '', failed: false });
  const show = (text: string, failed: boolean) => setNotice({ text, failed });
  return (
    <section aria-labelledby="task-attachments" className="flex flex-col gap-3">
      <h2 id="task-attachments">{t('tasks.attachments.title')}</h2>
      {props.items.length ? (
        <ul className="flex flex-col gap-2">
          {props.items.map((item) => (
            <Row
              key={item.id}
              taskId={props.taskId}
              item={item}
              people={props.people}
              onProblem={(text) => show(text, true)}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t('tasks.attachments.empty')}</p>
      )}
      {props.canEdit ? <UploadForm taskId={props.taskId} csrf={props.csrf} onDone={show} /> : null}
      <p
        role="status"
        className={`text-sm ${notice.failed ? 'text-danger-600' : 'text-success-600'}`}
      >
        {notice.text}
      </p>
    </section>
  );
}
