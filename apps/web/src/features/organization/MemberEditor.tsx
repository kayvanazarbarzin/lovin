'use client';
// Members of a unit (their home unit) or a team (T-348): add with the user picker, mark team leads,
// remove. Shown read-only without `iam.user.update`; the API checks every change.
import { Bidi, type Column, ConfirmButton, Table } from '@lavin/ui';
import { useState } from 'react';
import { removeMember, setMember } from '../../app/(app)/admin/organization/actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { ActionStatus } from '../users/ActionStatus.tsx';
import { UserPicker } from '../users/UserPicker.tsx';
import type { Member, MemberKind } from './model.ts';
import { useChange, type Run } from './useChange.ts';

interface Props {
  kind: MemberKind;
  id: string;
  members: Member[];
  canEdit: boolean;
  /** The table caption: the page title naming the unit or team. */
  caption: string;
}

type Cell = { row: Member; props: Props; busy: boolean; run: Run };
const DONE = 'organization.done.members' as const;

function LeadBox({ row, props, busy, run }: Cell) {
  const t = useT();
  const change = (isLead: boolean) =>
    run(() => setMember(props.kind, props.id, { userId: row.user_id, isLead }), DONE);
  return (
    <input
      type="checkbox"
      aria-label={t('organization.leadOf', { name: row.display_name })}
      checked={row.is_lead === true}
      disabled={!props.canEdit || busy}
      onChange={(event) => change(event.target.checked)}
    />
  );
}

function RemoveButton({ row, props, busy, run }: Cell) {
  const t = useT();
  const locale = useLocale();
  return (
    <ConfirmButton
      locale={locale}
      size="sm"
      disabled={busy}
      aria-label={t('organization.removeMember', { name: row.display_name })}
      question={t('organization.removeMember.question', { name: row.display_name })}
      consequence={t('organization.removeMember.consequence')}
      action={t('users.remove')}
      onConfirm={() => run(() => removeMember(props.kind, props.id, row.user_id), DONE)}
    />
  );
}

function useColumns(props: Props, busy: boolean, run: Run): Column<Member>[] {
  const t = useT();
  const cell = (row: Member) => ({ row, props, busy, run });
  return [
    { key: 'name', header: t('users.name'), cell: (row) => <bdi>{row.display_name}</bdi> },
    {
      key: 'username',
      header: t('users.username'),
      cell: (row) => <Bidi dir="ltr">{row.username}</Bidi>,
    },
    ...(props.kind === 'team'
      ? [
          {
            key: 'lead',
            header: t('organization.lead'),
            cell: (row: Member) => <LeadBox {...cell(row)} />,
          },
        ]
      : []),
    ...(props.canEdit
      ? [
          {
            key: 'remove',
            header: t('users.actions'),
            cell: (row: Member) => <RemoveButton {...cell(row)} />,
          },
        ]
      : []),
  ];
}

function AddMember({ props, run }: { props: Props; run: Run }) {
  const t = useT();
  const [lead, setLead] = useState(false);
  const add = (userId: string) =>
    run(() => setMember(props.kind, props.id, { userId, isLead: lead }), DONE);
  return (
    <div className="flex flex-col gap-2 rounded-control border border-line bg-surface p-4">
      <UserPicker onPick={(user) => add(user.id)} />
      {props.kind === 'team' ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={lead}
            onChange={(event) => setLead(event.target.checked)}
          />
          {t('organization.lead')}
        </label>
      ) : null}
    </div>
  );
}

export function MemberEditor(props: Props) {
  const t = useT();
  const { busy, run, message } = useChange();
  const columns = useColumns(props, busy, run);
  return (
    <div className="flex flex-col gap-4">
      {props.members.length === 0 ? (
        <p className="text-sm text-muted">{t('organization.noMembers')}</p>
      ) : (
        <Table
          caption={props.caption}
          columns={columns}
          rows={props.members}
          rowKey={(row) => row.user_id}
        />
      )}
      {props.canEdit ? <AddMember props={props} run={run} /> : null}
      <ActionStatus message={message} />
    </div>
  );
}
