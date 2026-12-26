'use client';
// Make or edit a customer group (T-537): name, key and kind (fixed once made), and for a rule or
// mixed group its condition sets with a preview of the accounts they match now. Every save is a
// new version; the worker then applies it to the accounts. Deleting asks once more.
import type { MessageKey } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  createGroup,
  deleteGroup,
  editGroup,
  previewGroup,
} from '../../app/(app)/crm/groups/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { useUnsavedValue } from '../shell/useUnsaved.ts';
import {
  completeRule,
  GROUP_KINDS,
  newSet,
  ruleless,
  type CustomerGroup,
  type GroupKind,
  type GroupPreview,
  type GroupRule,
} from './group-model.ts';
import { GroupRuleEditor, type Lists } from './GroupRuleEditor.tsx';
import { Notice, type Message } from './Notice.tsx';

const CODES: Readonly<Record<string, MessageKey>> = {
  GROUP_KEY_TAKEN: 'crm.group.problem.key',
  GROUP_RULE_KIND: 'crm.group.problem.kind',
  VERSION_CONFLICT: 'crm.problem.stale',
  VALIDATION_FAILED: 'crm.problem.invalid',
};

interface Entry {
  key: string;
  name: string;
  kind: GroupKind;
  rule: GroupRule;
}

function useSave(group?: CustomerGroup) {
  const router = useRouter();
  const [base, setBase] = useState(group);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  async function save(entry: Entry, markSaved: () => void) {
    const rule = ruleless(entry.kind) ? undefined : completeRule(entry.rule);
    if (!ruleless(entry.kind) && !rule?.any.length)
      return setMessage({ key: 'crm.group.problem.rule', error: true });
    const withRule = rule ? { rule } : {};
    setBusy(true);
    const outcome = base
      ? await settled(
          editGroup({ id: base.id, version: base.version }, { name: entry.name, ...withRule }),
        )
      : await settled(
          createGroup({ key: entry.key, name: entry.name, kind: entry.kind, ...withRule }),
        );
    setBusy(false);
    if (!outcome.ok) return setMessage({ key: problemKey(CODES, outcome), error: true });
    if (!base) return router.push(`/crm/groups/${outcome.value.id}`);
    markSaved();
    setBase(outcome.value);
    setMessage({ key: 'crm.saved', error: false });
    router.refresh();
  }
  return { save, message, busy, editing: Boolean(base) };
}

function Preview({ rule }: { rule: GroupRule }) {
  const t = useT();
  const [result, setResult] = useState<GroupPreview | 'incomplete' | null>(null);
  async function run() {
    const complete = completeRule(rule);
    if (!complete?.any.length) return setResult('incomplete');
    const outcome = await settled(previewGroup(complete));
    setResult(outcome.ok ? outcome.value : null);
  }
  return (
    <section aria-label={t('crm.group.preview')} className="flex flex-col gap-2">
      <div>
        <Button type="button" variant="secondary" onClick={() => void run()}>
          {t('crm.group.preview')}
        </Button>
      </div>
      <p role="status" className="text-sm">
        {result === 'incomplete' ? t('crm.group.problem.rule') : null}
        {result && result !== 'incomplete'
          ? t('crm.group.previewCount', { count: result.total })
          : null}
      </p>
      {result && result !== 'incomplete' && result.items.length ? (
        <ul aria-label={t('crm.group.previewCaption')} className="list-inside list-disc text-sm">
          {result.items.map((item) => (
            <li key={item.account_id}>{item.name}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function HeadFields(props: {
  entry: Entry;
  editing: boolean;
  change: (next: Partial<Entry>) => void;
}) {
  const t = useT();
  const { entry, change } = props;
  return (
    <>
      <Input
        label={t('crm.group.name')}
        value={entry.name}
        maxLength={120}
        required
        onChange={(event) => change({ name: event.target.value })}
      />
      <Input
        label={t('crm.group.key')}
        value={entry.key}
        dir="ltr"
        maxLength={40}
        pattern="[a-z0-9_]{1,40}"
        required
        disabled={props.editing}
        onChange={(event) => change({ key: event.target.value })}
      />
      <SelectField
        label={t('crm.group.kind')}
        value={entry.kind}
        options={GROUP_KINDS.map((kind) => ({
          value: kind,
          label: t(`crm.group.kind.${kind}`),
          disabled: props.editing && kind !== entry.kind,
        }))}
        onChange={(value) => change({ kind: value as GroupKind })}
      />
    </>
  );
}

function RuleSection(props: {
  rule: GroupRule;
  lists: Lists;
  onChange: (rule: GroupRule) => void;
}) {
  const t = useT();
  return (
    <section aria-label={t('crm.group.rule')} className="flex flex-col gap-3">
      <h3>{t('crm.group.rule')}</h3>
      <GroupRuleEditor rule={props.rule} lists={props.lists} onChange={props.onChange} />
      <Preview rule={props.rule} />
    </section>
  );
}

export function GroupEditor(props: { group?: CustomerGroup; lists: Lists }) {
  const t = useT();
  const { group } = props;
  const [entry, setEntry] = useState<Entry>({
    key: group?.key ?? '',
    name: group?.name ?? '',
    kind: group?.kind ?? 'rule',
    rule: group?.rule.any.length ? group.rule : { any: [newSet()] },
  });
  const markSaved = useUnsavedValue(entry);
  const { save, message, busy, editing } = useSave(group);
  const change = (next: Partial<Entry>) => setEntry((current) => ({ ...current, ...next }));
  const title = editing ? t('crm.group.edit') : t('crm.group.create');
  return (
    <form
      aria-label={title}
      className="flex flex-col gap-4 rounded-control border border-line bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save(entry, markSaved);
      }}
    >
      <h2>{title}</h2>
      <HeadFields entry={entry} editing={editing} change={change} />
      {ruleless(entry.kind) ? null : (
        <RuleSection rule={entry.rule} lists={props.lists} onChange={(rule) => change({ rule })} />
      )}
      <Notice message={message} />
      <div>
        <Button type="submit" disabled={busy}>
          {editing ? t('crm.save') : t('crm.create')}
        </Button>
      </div>
    </form>
  );
}

export function DeleteGroup({ group }: { group: CustomerGroup }) {
  const t = useT();
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  async function remove() {
    const outcome = await settled(deleteGroup({ id: group.id, version: group.version }));
    if (!outcome.ok) return setMessage({ key: problemKey(CODES, outcome), error: true });
    router.push('/crm/groups');
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {asking ? (
        <>
          <span className="text-sm">{t('crm.group.deleteAsk', { name: group.name })}</span>
          <Button type="button" variant="danger" onClick={() => void remove()}>
            {t('crm.group.deleteYes')}
          </Button>
        </>
      ) : (
        <Button type="button" variant="secondary" onClick={() => setAsking(true)}>
          {t('crm.group.delete')}
        </Button>
      )}
      <Notice message={message} />
    </div>
  );
}
