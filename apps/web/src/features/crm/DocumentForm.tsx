'use client';
// Make a quote or contract for a deal, or a new version of one (T-542). Paragraphs are separated
// by an empty line. A new version supersedes the current one: it needs approval again and the
// old version's customer link stops working. The page's idempotency key makes a retry one issue.
import { toLatinDigits, type MessageKey } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { issueDocument, reviseDocument } from '../../app/(app)/crm/deals/document-actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { useUnsavedValue } from '../shell/useUnsaved.ts';
import {
  readDiscount,
  readParagraphs,
  type SalesDocument,
  type Template,
} from './document-model.ts';
import { Notice, type Message } from './Notice.tsx';

const CODES: Readonly<Record<string, MessageKey>> = {
  VALIDATION_FAILED: 'crm.problem.invalid',
  DOCUMENT_VERSION_CHANGED: 'crm.problem.stale',
  DOCUMENT_STATE_CONFLICT: 'crm.document.problem.state',
  DOCUMENT_NOT_FOUND: 'common.forbidden',
};

interface Props {
  dealId: string;
  /** Templates the caller may create; empty when revising. */
  templates: Template[];
  /** The latest version, when making a new version of it. */
  document?: SalesDocument;
}

function useDocumentForm(props: Props) {
  const [entry, setEntry] = useState<Entry>(() => ({
    template: props.templates[0] ?? 'quote',
    title: '',
    text: props.document?.paragraphs.join('\n\n') ?? '',
    discount: String(props.document?.discount_percent ?? ''),
  }));
  const change = (name: keyof Entry, value: string) =>
    setEntry((current) => ({ ...current, [name]: value }));
  const markSaved = useUnsavedValue(entry);
  const router = useRouter();
  const [key] = useState(() => crypto.randomUUID());
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  async function submit(entry: Entry) {
    const paragraphs = readParagraphs(entry.text);
    const discount = readDiscount(entry.discount, toLatinDigits);
    if (!paragraphs) return setMessage({ key: 'crm.document.problem.paragraphs', error: true });
    if (discount === null) return setMessage({ key: 'crm.document.problem.discount', error: true });
    const content = { paragraphs, discount_percent: discount };
    setBusy(true);
    const { title, template } = entry;
    const sent = props.document
      ? reviseDocument({ id: props.document.id, version: props.document.version }, content)
      : issueDocument({ ...content, dealId: props.dealId, title, template, key });
    const outcome = await settled(sent);
    setBusy(false);
    if (!outcome.ok) return setMessage({ key: problemKey(CODES, outcome), error: true });
    if (!props.document)
      return router.push(`/crm/deals/${props.dealId}/documents/${outcome.value.id}`);
    markSaved();
    setMessage({ key: 'crm.saved', error: false });
    router.refresh();
  }
  return { submit: () => submit(entry), message, busy, entry, change };
}

function TextField(props: { value: string; onChange: (value: string) => void }) {
  const t = useT();
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {t('crm.document.paragraphs')}
      </label>
      <textarea
        id={id}
        required
        value={props.value}
        maxLength={60000}
        onChange={(event) => props.onChange(event.target.value)}
        className="min-h-40 rounded-control border border-line p-2 text-sm"
      />
    </div>
  );
}

type Entry = { template: Template; title: string; text: string; discount: string };

function CreateFields(props: {
  templates: Template[];
  entry: Entry;
  change: (name: keyof Entry, value: string) => void;
}) {
  const t = useT();
  return (
    <>
      <SelectField
        label={t('crm.document.template')}
        value={props.entry.template}
        options={props.templates.map((item) => ({
          value: item,
          label: t(`sale.template.${item}`),
        }))}
        onChange={(value) => props.change('template', value)}
      />
      <Input
        label={t('crm.field.title')}
        value={props.entry.title}
        maxLength={200}
        required
        onChange={(event) => props.change('title', event.target.value)}
      />
    </>
  );
}

export function DocumentForm(props: Props) {
  const t = useT();
  const { submit, message, busy, entry, change } = useDocumentForm(props);
  const heading = props.document ? t('crm.document.revise') : t('crm.documents.new');
  return (
    <form
      aria-label={heading}
      className="flex max-w-2xl flex-col gap-3 rounded-control border border-line bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2>{heading}</h2>
      {props.document ? (
        <p className="text-sm text-muted">{t('crm.document.reviseHint')}</p>
      ) : (
        <CreateFields templates={props.templates} entry={entry} change={change} />
      )}
      <TextField value={entry.text} onChange={(value) => change('text', value)} />
      <Input
        label={t('crm.document.discount')}
        value={entry.discount}
        inputMode="decimal"
        dir="ltr"
        maxLength={6}
        onChange={(event) => change('discount', event.target.value)}
      />
      <Notice message={message} />
      <div>
        <Button type="submit" disabled={busy}>
          {props.document ? t('crm.document.saveVersion') : t('crm.document.create')}
        </Button>
      </div>
    </form>
  );
}
