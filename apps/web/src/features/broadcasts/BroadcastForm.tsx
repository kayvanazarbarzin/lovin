'use client';
// A new broadcast (T-614): the account it is sent from, whom it reaches (a saved segment, or
// contacts picked by hand) and the message. It makes a draft; a second person has to approve it.
import { Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createBroadcast } from '../../app/(app)/broadcasts/actions.ts';
import { TextArea } from '../content/TextArea.tsx';
import type { Option } from '../crm/picker-model.ts';
import type { Segment } from '../marketing/campaign-model.ts';
import { FormShell, useAction } from '../marketing/FormShell.tsx';
import { SegmentPicker } from '../marketing/SegmentPicker.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { useUnsavedValue } from '../shell/useUnsaved.ts';
import {
  draftProblem,
  MAX_SUBJECT,
  MAX_TEXT,
  type DraftForm,
  type SendingAccount,
} from './broadcast-model.ts';
import { ContactPicks } from './ContactPicks.tsx';

interface FormProps {
  accounts: SendingAccount[];
  /** Null when the person may not see segments. */
  segments: Segment[] | null;
  contacts: Option[];
}
const EMPTY = { segmentVersionId: '', subject: '', text: '' };

function useDraft({ accounts, segments }: FormProps) {
  const router = useRouter();
  const t = useT();
  const { busy, notice, setNotice, run } = useAction();
  const [form, setForm] = useState<Omit<DraftForm, 'contactIds'>>({
    ...EMPTY,
    accountId: accounts.length === 1 ? (accounts[0]?.id ?? '') : '',
    audience: segments ? 'segment' : 'contacts',
  });
  const [picked, setPicked] = useState<Option[]>([]);
  const saved = useUnsavedValue({ form, picked });
  const account = accounts.find((one) => one.id === form.accountId);
  const submit = () => {
    const draft = { ...form, contactIds: picked.map((one) => one.value) };
    const problem = draftProblem(draft, account?.provider);
    if (problem) return setNotice(t(problem));
    void run(
      () => createBroadcast(draft),
      (broadcast) => {
        saved();
        router.push(`/broadcasts/${broadcast.id}`);
      },
    );
  };
  const set = (part: Partial<typeof form>) => setForm((current) => ({ ...current, ...part }));
  return { form, set, picked, setPicked, account, submit, busy, notice };
}

type Draft = ReturnType<typeof useDraft>;

function Audience({ draft, segments, contacts }: FormProps & { draft: Draft }) {
  const t = useT();
  const { form, set, account } = draft;
  return (
    <fieldset className="flex flex-col gap-3 rounded-control border border-line p-3 md:col-span-2">
      <legend className="px-1 text-sm font-medium">{t('broadcast.audience')}</legend>
      {segments ? (
        <SelectField
          label={t('broadcast.audience.kind')}
          value={form.audience}
          options={(['segment', 'contacts'] as const).map((kind) => ({
            value: kind,
            label: t(`broadcast.audience.${kind}`),
          }))}
          onChange={(kind) => set({ audience: kind === 'segment' ? 'segment' : 'contacts' })}
        />
      ) : null}
      {segments && form.audience === 'segment' ? (
        <SegmentPicker
          segments={segments}
          channel={account?.provider ?? ''}
          value={form.segmentVersionId}
          onChange={(segmentVersionId) => set({ segmentVersionId })}
        />
      ) : (
        <ContactPicks options={contacts} picked={draft.picked} onChange={draft.setPicked} />
      )}
      <p className="text-sm text-muted">{t('broadcast.audience.hint')}</p>
    </fieldset>
  );
}

function Content({ draft }: { draft: Draft }) {
  const t = useT();
  const { form, set, account } = draft;
  return (
    <div className="flex flex-col gap-3 md:col-span-2">
      {account?.provider === 'email' ? (
        <Input
          label={t('broadcast.subject')}
          value={form.subject}
          maxLength={MAX_SUBJECT}
          onChange={(event) => set({ subject: event.target.value })}
        />
      ) : null}
      <TextArea
        label={t('broadcast.text')}
        value={form.text}
        maxLength={MAX_TEXT}
        rows={8}
        onChange={(text) => set({ text })}
      />
    </div>
  );
}

export function BroadcastForm(props: FormProps) {
  const t = useT();
  const draft = useDraft(props);
  return (
    <FormShell
      label={t('broadcast.new')}
      submit={t('broadcast.create')}
      busy={draft.busy}
      notice={draft.notice}
      onSubmit={draft.submit}
    >
      <SelectField
        label={t('broadcast.account')}
        value={draft.form.accountId}
        options={[
          { value: '', label: t('broadcast.account.none') },
          ...props.accounts.map((one) => ({ value: one.id, label: one.display_name })),
        ]}
        onChange={(accountId) => draft.set({ accountId, segmentVersionId: '' })}
      />
      <Audience {...props} draft={draft} />
      <Content draft={draft} />
    </FormShell>
  );
}
