'use client';
// AD group → role mappings (T-347): list, add, remove, and approve or reject a mapping to a role
// with a sensitive permission (a second admin decides; the API enforces it).
import { formatDate, type MessageKey } from '@lavin/i18n';
import { Bidi, Button, type Column, ConfirmButton, Input, Table } from '@lavin/ui';
import { useId, useState } from 'react';
import {
  addMapping,
  decideMapping,
  removeMapping,
} from '../../app/(app)/admin/users/groups/actions.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { ActionStatus, useAction } from './ActionStatus.tsx';
import { BindingAdder } from './BindingAdder.tsx';
import type { Binding, GroupMapping, GroupMappingsView } from './model.ts';
import { useDescribe } from './RoleEditor.tsx';

type Pending = GroupMappingsView['pending'][number];
type Run = ReturnType<typeof useAction>['run'];
interface Part {
  view: GroupMappingsView;
  busy: boolean;
  run: Run;
}

const DONE: Record<string, MessageKey> = {
  applied: 'groups.done.applied',
  pending_approval: 'groups.done.pending',
  rejected: 'groups.done.rejected',
};
const doneMessage = (status: string) => DONE[status] ?? 'groups.done.applied';

function useColumns({ view, busy, run }: Part): Column<GroupMapping>[] {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribe(view.choices);
  const remove = (row: GroupMapping) =>
    run(
      () => removeMapping(row.id),
      () => 'groups.done.removed',
    );
  return [
    {
      key: 'group',
      header: t('groups.group'),
      cell: (row) => <Bidi dir="ltr">{row.group_ref}</Bidi>,
    },
    { key: 'role', header: t('users.role'), cell: (row) => describe.role(row) },
    { key: 'scope', header: t('users.scope'), cell: (row) => describe.scope(row) },
    {
      key: 'remove',
      header: t('users.actions'),
      cell: (row) => (
        <ConfirmButton
          locale={locale}
          size="sm"
          disabled={busy}
          aria-label={t('groups.remove', { group: row.group_ref })}
          question={t('groups.remove.question', { group: row.group_ref })}
          consequence={t('groups.remove.consequence')}
          action={t('users.remove')}
          onConfirm={() => remove(row)}
        />
      ),
    },
  ];
}

function MappingTable(part: Part) {
  const t = useT();
  const columns = useColumns(part);
  const rows = part.view.mappings;
  if (rows.length === 0) return <p className="text-sm text-muted">{t('groups.none')}</p>;
  return (
    <Table caption={t('groups.title')} columns={columns} rows={rows} rowKey={(row) => row.id} />
  );
}

function PendingItem(props: Part & { request: Pending; requester: string }) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribe(props.view.choices);
  const { request, busy, run } = props;
  const decide = (decision: 'approve' | 'reject') =>
    run(() => decideMapping(request.id, decision), doneMessage);
  const when = formatDate(new Date(request.created_at), { withTime: true, locale });
  return (
    <li className="flex flex-wrap items-center gap-2">
      <Bidi dir="ltr">{request.group_ref}</Bidi>
      <span>
        · {describe.role(request)} · {describe.scope(request)} · {t('groups.requestedBy')}:{' '}
        <bdi>{props.requester}</bdi> · {when}
      </span>
      <Button size="sm" disabled={busy} onClick={() => decide('approve')}>
        {t('groups.approve')}
      </Button>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => decide('reject')}>
        {t('groups.reject')}
      </Button>
    </li>
  );
}

function PendingMappings(props: Part & { names: Record<string, string> }) {
  const t = useT();
  const { pending } = props.view;
  if (pending.length === 0) return null;
  return (
    <section
      aria-labelledby="pending-mappings"
      className="flex flex-col gap-2 rounded-control border border-warning-600 p-4"
    >
      <h2 id="pending-mappings">{t('groups.pending')}</h2>
      <ul className="flex flex-col gap-3 text-sm">
        {pending.map((request) => (
          <PendingItem
            key={request.id}
            {...props}
            request={request}
            requester={props.names[request.requested_by] ?? request.requested_by}
          />
        ))}
      </ul>
    </section>
  );
}

function MappingAdder({ view, busy, run }: Part) {
  const t = useT();
  const listId = useId();
  const [group, setGroup] = useState('');
  const add = (binding: Binding) =>
    run(async () => {
      const outcome = await settled(addMapping(group, binding));
      if (outcome.ok) setGroup('');
      return outcome;
    }, doneMessage);
  return (
    <BindingAdder
      choices={view.choices}
      disabled={busy}
      onAdd={add}
      legend={t('groups.addTitle')}
      extraReady={group.trim() !== ''}
    >
      <Input
        label={t('groups.group')}
        hint={t('groups.groupHint')}
        dir="ltr"
        list={listId}
        maxLength={512}
        value={group}
        onChange={(event) => setGroup(event.target.value)}
      />
      <datalist id={listId}>
        {view.choices.groups.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </BindingAdder>
  );
}

export function GroupMappings({
  view,
  names,
}: {
  view: GroupMappingsView;
  names: Record<string, string>;
}) {
  const { busy, run, message } = useAction();
  const part = { view, busy, run };
  return (
    <div className="flex flex-col gap-4">
      <PendingMappings {...part} names={names} />
      <MappingTable {...part} />
      <MappingAdder {...part} />
      <ActionStatus message={message} />
    </div>
  );
}
