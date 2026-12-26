'use client';
// A user's direct role bindings (T-346): remove, add and save the whole set. A role with a
// sensitive permission waits for a second approver, who approves it here.
import { formatDate } from '@lavin/i18n';
import { Button, Table, type Column } from '@lavin/ui';
import { useState, useTransition } from 'react';
import { approveRoles, saveRoles } from '../../app/(app)/admin/users/actions.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { BindingAdder } from './BindingAdder.tsx';
import {
  roleOutcomeMessage,
  sameBinding,
  SCOPE_LABEL,
  type Binding,
  type RoleOutcome,
  type RolesView,
} from './model.ts';

type Row = Binding & { key: string };

export function useDescribe(choices: RolesView['choices']) {
  const t = useT();
  const named = (list: { id: string; name: string }[], id: string | null) =>
    list.find((item) => item.id === id)?.name ?? id ?? '';
  return {
    role: (binding: Binding) => named(choices.roles, binding.role_id),
    scope: (binding: Binding) =>
      binding.scope_type === 'tenant'
        ? t('users.scope.tenant')
        : `${t(SCOPE_LABEL[binding.scope_type])}: ${named(
            binding.scope_type === 'team' ? choices.teams : choices.business_units,
            binding.scope_id,
          )}`,
  };
}

function PendingChange(props: {
  view: RolesView;
  requester: string;
  busy: boolean;
  onApprove: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribe(props.view.choices);
  const pending = props.view.pending;
  if (!pending) return null;
  const when = formatDate(new Date(pending.created_at), { withTime: true, locale });
  return (
    <section
      aria-labelledby="pending-title"
      className="flex flex-col gap-2 rounded-control border border-warning-600 p-4"
    >
      <h2 id="pending-title">{t('users.pending.title')}</h2>
      <p className="text-sm text-muted">
        {t('users.pending.by', { name: props.requester, time: when })}
      </p>
      <ul className="list-disc ps-6 text-sm">
        {pending.bindings.map((binding) => (
          <li key={`${binding.role_id}-${binding.scope_id ?? ''}`}>
            {describe.role(binding)} · {describe.scope(binding)}
          </li>
        ))}
      </ul>
      <div>
        <Button disabled={props.busy} onClick={props.onApprove}>
          {t('users.pending.approve')}
        </Button>
      </div>
    </section>
  );
}

function BindingTable(props: {
  bindings: Binding[];
  choices: RolesView['choices'];
  busy: boolean;
  onRemove: (binding: Binding) => void;
}) {
  const t = useT();
  const describe = useDescribe(props.choices);
  const rows: Row[] = props.bindings.map((binding) => ({
    ...binding,
    key: `${binding.role_id}|${binding.scope_id ?? ''}`,
  }));
  const columns: Column<Row>[] = [
    { key: 'role', header: t('users.role'), cell: (row) => describe.role(row) },
    { key: 'scope', header: t('users.scope'), cell: (row) => describe.scope(row) },
    {
      key: 'remove',
      header: t('users.actions'),
      cell: (row) => (
        <Button
          size="sm"
          variant="secondary"
          disabled={props.busy}
          aria-label={t('users.removeRole', { role: describe.role(row) })}
          onClick={() => props.onRemove(row)}
        >
          {t('users.remove')}
        </Button>
      ),
    },
  ];
  return (
    <Table caption={t('users.roles')} columns={columns} rows={rows} rowKey={(row) => row.key} />
  );
}

export function RoleEditor({ view, requester }: { view: RolesView; requester: string }) {
  const t = useT();
  const [bindings, setBindings] = useState<Binding[]>(view.bindings);
  // After a save the page reloads the view: start again from the stored set, keep the message.
  const [base, setBase] = useState(view.etag);
  if (base !== view.etag) {
    setBase(view.etag);
    setBindings(view.bindings);
  }
  const [outcome, setOutcome] = useState<RoleOutcome>();
  const [busy, start] = useTransition();
  const remove = (row: Binding) =>
    setBindings(bindings.filter((binding) => !sameBinding(binding, row)));
  const add = (binding: Binding) => {
    if (!bindings.some((item) => sameBinding(item, binding))) setBindings([...bindings, binding]);
  };
  const act = (action: () => Promise<RoleOutcome>) =>
    start(async () => setOutcome(await settled(action())));
  const save = () => act(() => saveRoles(view.user.id, view.etag, bindings));
  const approve = () => act(() => approveRoles(view.user.id, view.pending?.id ?? ''));
  return (
    <div className="flex flex-col gap-4">
      <PendingChange view={view} requester={requester} busy={busy} onApprove={approve} />
      <BindingTable bindings={bindings} choices={view.choices} busy={busy} onRemove={remove} />
      <BindingAdder choices={view.choices} disabled={busy} onAdd={add} />
      <div>
        <Button disabled={busy} onClick={save}>
          {t('users.save')}
        </Button>
      </div>
      <p role="status" className={outcome?.ok === false ? 'text-danger-600' : 'text-success-600'}>
        {outcome ? roleOutcomeMessage(outcome, t) : null}
      </p>
    </div>
  );
}
