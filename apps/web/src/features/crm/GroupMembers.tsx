'use client';
// A customer group's accounts (T-537), as far as the user may see them: rule members and hand
// includes, and for a mixed group the hand excludes. A manager adds an account by hand (manual
// and mixed groups), excludes a rule member (mixed), or takes a hand decision back.
import type { MessageKey } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { setMember } from '../../app/(app)/crm/groups/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import type { CustomerGroup, GroupAccount } from './group-model.ts';
import { Notice, type Message } from './Notice.tsx';
import type { Option } from './RecordForm.tsx';
import { RecordPicker } from './RecordPicker.tsx';

const CODES: Readonly<Record<string, MessageKey>> = { GROUP_KIND: 'crm.group.problem.kind' };
type Manual = 'include' | 'exclude' | null;

function useMember(groupId: string) {
  const router = useRouter();
  const [message, setMessage] = useState<Message>(null);
  async function change(accountId: string, manual: Manual) {
    const outcome = await setMember({ groupId, accountId, manual });
    if (!outcome.ok) return setMessage({ key: problemKey(CODES, outcome), error: true });
    setMessage(null);
    router.refresh();
  }
  return { change, message };
}

/** The hand action a row offers, if any. */
function actionOf(
  group: CustomerGroup,
  item: GroupAccount,
): { key: MessageKey; manual: Manual } | null {
  if (item.source === 'exclude') return { key: 'crm.group.restore', manual: null };
  if (item.source === 'include') return { key: 'crm.group.remove', manual: null };
  return group.kind === 'mixed' ? { key: 'crm.group.exclude', manual: 'exclude' } : null;
}

interface TableProps {
  group: CustomerGroup;
  canManage: boolean;
  change: (accountId: string, manual: Manual) => Promise<void>;
}

function MemberRow(props: TableProps & { item: GroupAccount }) {
  const t = useT();
  const { item } = props;
  const action = props.canManage ? actionOf(props.group, item) : null;
  return (
    <tr className="border-b border-line">
      <td className="p-2">
        <a href={`/crm/accounts/${item.account_id}`} className="text-brand-700 underline">
          {item.name || '—'}
        </a>
      </td>
      <td className="p-2">{t(`crm.group.source.${item.source}`)}</td>
      {props.canManage ? (
        <td className="p-2">
          {action ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void props.change(item.account_id, action.manual)}
            >
              {t(action.key, { name: item.name })}
            </Button>
          ) : null}
        </td>
      ) : null}
    </tr>
  );
}

function AccountTable(props: TableProps & { caption: string; items: GroupAccount[] }) {
  const t = useT();
  if (!props.items.length) return <p className="text-sm">{t('crm.group.members.empty')}</p>;
  return (
    <table className="w-full text-sm">
      <caption className="text-start font-semibold">{props.caption}</caption>
      <thead>
        <tr className="border-b border-line text-start">
          <th className="p-2 text-start">{t('crm.group.account')}</th>
          <th className="p-2 text-start">{t('crm.group.source')}</th>
          {props.canManage ? <th className="p-2 text-start">{t('crm.group.actions')}</th> : null}
        </tr>
      </thead>
      <tbody>
        {props.items.map((item) => (
          <MemberRow key={item.account_id} item={item} {...props} />
        ))}
      </tbody>
    </table>
  );
}

function AddAccount(props: { accounts: Option[]; add: (accountId: string) => Promise<void> }) {
  const t = useT();
  const [accountId, setAccountId] = useState('');
  return (
    <form
      aria-label={t('crm.group.add')}
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (accountId) void props.add(accountId);
      }}
    >
      <RecordPicker
        kind="accounts"
        label={t('crm.group.account')}
        value={accountId}
        options={props.accounts}
        empty={{ value: '', label: t('crm.noAccount') }}
        onChange={setAccountId}
      />
      <Button type="submit" variant="secondary">
        {t('crm.group.add')}
      </Button>
    </form>
  );
}

export function GroupMembers(props: {
  group: CustomerGroup;
  members: GroupAccount[];
  excluded: GroupAccount[];
  accounts: Option[];
  canManage: boolean;
}) {
  const t = useT();
  const { group, canManage } = props;
  const { change, message } = useMember(group.id);
  const table = { group, canManage, change };
  return (
    <section aria-label={t('crm.group.members.title')} className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">{t('crm.group.members.title')}</h2>
      {group.membership_current ? null : (
        <p role="status" className="text-sm">
          {t('crm.group.updating')}
        </p>
      )}
      {canManage && group.kind !== 'rule' ? (
        <AddAccount accounts={props.accounts} add={(accountId) => change(accountId, 'include')} />
      ) : null}
      <Notice message={message} />
      <AccountTable caption={t('crm.group.members.title')} items={props.members} {...table} />
      {group.kind === 'mixed' && props.excluded.length ? (
        <AccountTable caption={t('crm.group.excluded.title')} items={props.excluded} {...table} />
      ) : null}
    </section>
  );
}
