'use client';
// Interface texts admin (T-344): search by key or text, Persian and English side by side, edit one
// text for the whole tenant, or go back to the bundle default.
import type { Locale, Translate } from '@lavin/i18n';
import { Bidi, Button, Input, Table, type Column } from '@lavin/ui';
import { useState, useTransition, type ReactNode } from 'react';
import { revertTranslation } from '../../app/(app)/admin/translations/actions.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import {
  outcomeKey,
  type Editing,
  type TranslationItem,
  type TranslationList,
  type TranslationOutcome,
} from './model.ts';
import { TranslationEditor } from './TranslationEditor.tsx';

interface CellProps {
  item: TranslationItem;
  locale: Locale;
  busy: boolean;
  onEdit: (editing: Editing) => void;
  onRevert: (editing: Editing) => void;
}

function TextCell({ item, locale, busy, onEdit, onRevert }: CellProps) {
  const t = useT();
  const text = item[locale];
  const editing = { key: item.key, locale, text };
  return (
    <div className="flex flex-col gap-1" data-testid={`text-${locale}-${item.key}`}>
      <span dir="auto">{text.override ?? text.default}</span>
      {text.override !== null ? (
        <span className="text-xs text-muted">
          {t('translations.overridden')} · <bdi dir="auto">{text.default}</bdi>
        </span>
      ) : null}
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => onEdit(editing)}>
          {t('translations.edit')}
        </Button>
        {text.override !== null ? (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => onRevert(editing)}>
            {t('translations.revert')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function columns(t: Translate, cell: (item: TranslationItem, locale: Locale) => ReactNode) {
  const list: Column<TranslationItem>[] = [
    {
      key: 'key',
      header: t('translations.key'),
      cell: (item) => <Bidi dir="ltr">{item.key}</Bidi>,
    },
    { key: 'fa', header: t('translations.fa'), cell: (item) => cell(item, 'fa') },
    { key: 'en', header: t('translations.en'), cell: (item) => cell(item, 'en') },
  ];
  return list;
}

function Search({ query }: { query: string }) {
  const t = useT();
  return (
    <form method="get" role="search" className="flex items-end gap-2">
      <Input name="q" label={t('translations.search')} defaultValue={query} maxLength={200} />
      <Button type="submit" variant="secondary">
        {t('translations.searchButton')}
      </Button>
    </form>
  );
}

/** The matching texts, or a note when there are none or more than the API returns. */
function Results(props: {
  list: TranslationList;
  cell: (item: TranslationItem, locale: Locale) => ReactNode;
}) {
  const t = useT();
  const locale = useLocale();
  const { items, total } = props.list;
  if (items.length === 0) return <p className="text-muted">{t('translations.empty')}</p>;
  return (
    <>
      {total > items.length ? (
        <p className="text-sm text-muted">
          {t('translations.shown', { shown: items.length, total })}
        </p>
      ) : null}
      <Table
        caption={t('translations.caption')}
        rows={items}
        rowKey={(item) => item.key}
        columns={columns(t, props.cell)}
        locale={locale}
      />
    </>
  );
}

export function TranslationsAdmin({ list, query }: { list: TranslationList; query: string }) {
  const t = useT();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [outcome, setOutcome] = useState<TranslationOutcome>();
  const [pending, startTransition] = useTransition();
  const done = (result: TranslationOutcome | null) => {
    setEditing(null);
    if (result) setOutcome(result);
  };
  const revert = (target: Editing) =>
    startTransition(async () => {
      done(await settled(revertTranslation({ ...target, version: target.text.version })));
    });
  const cell = (item: TranslationItem, language: Locale) => (
    <TextCell
      item={item}
      locale={language}
      busy={pending || editing !== null}
      onEdit={setEditing}
      onRevert={revert}
    />
  );
  return (
    <div className="flex flex-col gap-4">
      <Search query={query} />
      <p role="status" className={outcome?.ok === false ? 'text-danger-600' : 'text-success-600'}>
        {outcome ? t(outcomeKey(outcome)) : null}
      </p>
      {editing ? (
        <TranslationEditor
          key={`${editing.locale}:${editing.key}`}
          editing={editing}
          onDone={done}
        />
      ) : null}
      <Results list={list} cell={cell} />
    </div>
  );
}
