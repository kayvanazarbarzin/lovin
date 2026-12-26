'use client';
// Editor of one text in one language (T-344): starts from the current text, shows the default and
// the placeholders that must stay; the API has the last word on both.
import { placeholdersOf } from '@lavin/i18n';
import { Bidi, Button } from '@lavin/ui';
import { useState, useTransition } from 'react';
import { saveTranslation } from '../../app/(app)/admin/translations/actions.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { TextAreaField } from '../shell/TextAreaField.tsx';
import type { Editing, TranslationOutcome } from './model.ts';

/** What is being edited: the key, its language and its default text with the placeholders. */
function Heading({ editing }: { editing: Editing }) {
  const t = useT();
  const { key, locale, text } = editing;
  const placeholders = placeholdersOf(text.default).map((name) => `{${name}}`);
  return (
    <>
      <h2 id="translation-editor">
        {t('translations.editTitle', { language: t(`translations.${locale}`) })}{' '}
        <Bidi dir="ltr">{key}</Bidi>
      </h2>
      <dl className="flex flex-col gap-1 text-sm">
        <dt className="text-muted">{t('translations.default')}</dt>
        <dd dir="auto">{text.default}</dd>
      </dl>
      {placeholders.length > 0 ? (
        <p className="text-sm text-muted">
          {t('translations.placeholders', {
            names: placeholders.join(t('common.listSeparator')),
          })}
        </p>
      ) : null}
    </>
  );
}

export function TranslationEditor(props: {
  editing: Editing;
  onDone: (outcome: TranslationOutcome | null) => void;
}) {
  const { key, locale, text } = props.editing;
  const t = useT();
  const [value, setValue] = useState(text.override ?? text.default);
  const [pending, startTransition] = useTransition();
  const save = () =>
    startTransition(async () => {
      props.onDone(await settled(saveTranslation({ locale, key, version: text.version }, value)));
    });
  return (
    <section
      aria-labelledby="translation-editor"
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4"
    >
      <Heading editing={props.editing} />
      <TextAreaField
        label={t('translations.text')}
        value={value}
        onChange={setValue}
        maxLength={1000}
      />
      <div className="flex gap-2">
        <Button disabled={pending || !value.trim()} onClick={save}>
          {t('common.save')}
        </Button>
        <Button variant="secondary" disabled={pending} onClick={() => props.onDone(null)}>
          {t('common.cancel')}
        </Button>
      </div>
    </section>
  );
}
