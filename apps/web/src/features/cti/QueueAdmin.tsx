'use client';
// Queues on the call-center admin page (T-582): each PBX queue with the skill it needs, the
// members the gateway applied and its sync state; one form defines a queue or changes its skill.
import { formatDate, formatNumber } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useState, useTransition, type FormEvent } from 'react';
import { saveQueue } from '../../app/(app)/admin/cti/queues/actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { FormNotice, type Notice } from './FormNotice.tsx';
import type { AdminQueue } from './queue-admin-model.ts';

export interface ConnectionChoice {
  id: string;
  name: string;
}

const HEADERS = [
  'cti.queues.column.name',
  'cti.queues.column.connection',
  'cti.queues.column.skill',
  'cti.queues.column.sync',
  'cti.queues.column.members',
  'cti.queues.column.syncedAt',
  'cti.queues.column.actions',
] as const;

function QueueRow(props: { queue: AdminQueue; connection: string; onEdit: () => void }) {
  const t = useT();
  const locale = useLocale();
  const { queue } = props;
  const members = queue.members
    .map((member) =>
      t('cti.queues.member', {
        extension: member.extension,
        penalty: formatNumber(member.penalty, locale),
      }),
    )
    .join('، ');
  return (
    <tr className="border-t border-line align-top">
      <td dir="ltr" className="text-start font-mono">
        {queue.name}
      </td>
      <td>
        <bdi>{props.connection}</bdi>
      </td>
      <td dir="ltr" className="text-start font-mono">
        {queue.skill}
      </td>
      <td>
        {t(`cti.supervisor.syncStatus.${queue.sync_status}`)}
        {queue.error ? <bdi className="block text-xs text-danger-600">{queue.error}</bdi> : null}
      </td>
      <td>{members || '—'}</td>
      <td>
        {queue.synced_at ? formatDate(new Date(queue.synced_at), { locale, withTime: true }) : '—'}
      </td>
      <td>
        <Button variant="secondary" size="sm" onClick={props.onEdit}>
          {t('cti.queues.edit', { name: queue.name })}
        </Button>
      </td>
    </tr>
  );
}

function QueueTable(props: {
  queues: AdminQueue[];
  connections: ConnectionChoice[];
  onEdit: (queue: AdminQueue) => void;
}) {
  const t = useT();
  if (props.queues.length === 0) return <p>{t('cti.queues.empty')}</p>;
  const nameOf = (id: string) => props.connections.find((item) => item.id === id)?.name ?? id;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">{t('cti.queues.queues')}</caption>
        <thead>
          <tr>
            {HEADERS.map((key) => (
              <th key={key} scope="col" className="text-start">
                {t(key)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.queues.map((queue) => (
            <QueueRow
              key={queue.id}
              queue={queue}
              connection={nameOf(queue.connection_id)}
              onEdit={() => props.onEdit(queue)}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Where the queue is: a choice for a new queue, fixed (hidden) when its skill is changed. */
function QueuePlace(props: { editing: AdminQueue | null; connections: ConnectionChoice[] }) {
  const t = useT();
  const [connection, setConnection] = useState('');
  if (props.editing) {
    return (
      <>
        <input type="hidden" name="connection" value={props.editing.connection_id} />
        <input type="hidden" name="name" value={props.editing.name} />
      </>
    );
  }
  const options = [
    { value: '', label: t('cti.queues.form.choose') },
    ...props.connections.map((item) => ({ value: item.id, label: item.name })),
  ];
  return (
    <>
      <SelectField
        label={t('cti.queues.form.connection')}
        name="connection"
        value={connection}
        options={options}
        onChange={setConnection}
      />
      <Input
        name="name"
        dir="ltr"
        label={t('cti.queues.form.name')}
        hint={t('cti.queues.form.nameHint')}
        required
      />
    </>
  );
}

/** The form's inputs; a new key (another queue, or none) starts them afresh. */
function QueueFields(props: { editing: AdminQueue | null; connections: ConnectionChoice[] }) {
  const t = useT();
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <QueuePlace editing={props.editing} connections={props.connections} />
      <Input
        name="skill"
        dir="ltr"
        label={t('cti.queues.form.skill')}
        hint={t('cti.queues.form.skillHint')}
        defaultValue={props.editing?.skill ?? ''}
        required
      />
    </div>
  );
}

function useQueueSave(onDone: () => void) {
  const t = useT();
  const [notice, setNotice] = useState<Notice>(null);
  const [pending, startTransition] = useTransition();
  // Each save starts the inputs afresh (a new key), so a controlled choice never outlives them.
  const [saves, setSaves] = useState(0);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(async () => {
      const outcome = await saveQueue(data);
      if (!outcome.ok) return setNotice({ kind: 'alert', key: outcome.problem });
      const name = String(data.get('name') ?? '').trim();
      setNotice({ kind: 'status', text: t('cti.queues.saved', { name }) });
      setSaves((count) => count + 1);
      onDone();
    });
  };
  return { notice, pending, submit, saves };
}

function QueueForm(props: {
  editing: AdminQueue | null;
  connections: ConnectionChoice[];
  onDone: () => void;
}) {
  const t = useT();
  const { notice, pending, submit, saves } = useQueueSave(props.onDone);
  const { editing } = props;
  const title = editing
    ? t('cti.queues.form.editing', { name: editing.name })
    : t('cti.queues.form.new');
  return (
    <form
      onSubmit={submit}
      aria-label={title}
      className="flex flex-col gap-3 rounded-control border border-line p-4"
    >
      <h3 className="font-semibold">{title}</h3>
      <QueueFields
        key={`${editing?.id ?? 'new'}-${saves}`}
        editing={editing}
        connections={props.connections}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {t('cti.queues.form.save')}
        </Button>
        {editing ? (
          <Button type="button" variant="secondary" onClick={props.onDone}>
            {t('cti.queues.form.cancel')}
          </Button>
        ) : null}
      </div>
      <FormNotice notice={notice} />
    </form>
  );
}

export function QueueAdmin(props: { queues: AdminQueue[]; connections: ConnectionChoice[] }) {
  const t = useT();
  const [editing, setEditing] = useState<AdminQueue | null>(null);
  return (
    <section aria-labelledby="queues" className="flex flex-col gap-3">
      <h2 id="queues" className="text-lg font-semibold">
        {t('cti.queues.queues')}
      </h2>
      <QueueTable queues={props.queues} connections={props.connections} onEdit={setEditing} />
      {props.connections.length === 0 ? (
        <p>{t('cti.queues.form.noConnection')}</p>
      ) : (
        <QueueForm
          editing={editing}
          connections={props.connections}
          onDone={() => setEditing(null)}
        />
      )}
    </section>
  );
}
