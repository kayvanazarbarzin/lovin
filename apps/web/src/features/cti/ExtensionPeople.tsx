'use client';
// The people side of the extension mapping (T-346): add a line by picking a user instead of typing
// their id, and see who each mapped id is.
import { useEffect, useId, useState } from 'react';
import { userNames } from '../../app/(app)/admin/users/actions.ts';
import { answerOr } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { UserPicker } from '../users/UserPicker.tsx';

const LINE = /^\s*(\S+)\s+([0-9a-f-]{36})\s*$/iu;

/** `extension userId` lines of the mapping text. */
export function mappedLines(text: string) {
  return text.split('\n').flatMap((line) => {
    const match = LINE.exec(line);
    return match?.[1] && match[2] ? [{ extension: match[1], userId: match[2] }] : [];
  });
}

function ExtensionAdder({ onAdd }: { onAdd: (line: string) => void }) {
  const t = useT();
  const id = useId();
  const [extension, setExtension] = useState('');
  return (
    <fieldset className="flex flex-wrap items-start gap-3 rounded-control border border-line bg-surface p-3">
      <legend className="px-1 text-sm font-semibold">{t('cti.extensions.add')}</legend>
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-sm font-medium">
          {t('cti.extensions.number')}
        </label>
        <input
          id={id}
          dir="ltr"
          inputMode="numeric"
          autoComplete="off"
          className="h-10 w-28 rounded-control border border-line px-3 font-mono text-sm"
          value={extension}
          onChange={(event) => setExtension(event.target.value.trim())}
        />
      </div>
      {extension ? (
        <UserPicker
          onPick={(user) => {
            onAdd(`${extension} ${user.id}`);
            setExtension('');
          }}
        />
      ) : null}
    </fieldset>
  );
}

function MappedPeople({ text }: { text: string }) {
  const t = useT();
  const lines = mappedLines(text);
  const key = lines.map((line) => line.userId).join(',');
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!key) return;
    void answerOr(userNames(key.split(',')), () => ({})).then(setNames);
  }, [key]);
  if (lines.length === 0) return null;
  return (
    <section className="flex flex-col gap-1 text-sm">
      <h3>{t('cti.extensions.people')}</h3>
      <ul className="flex flex-col gap-1">
        {lines.map((line) => (
          <li key={`${line.extension}-${line.userId}`}>
            <bdi dir="ltr">{line.extension}</bdi>: <bdi>{names[line.userId] ?? line.userId}</bdi>
          </li>
        ))}
      </ul>
    </section>
  );
}

const appendLine = (text: string, line: string) => (text.trim() ? `${text.trim()}\n${line}` : line);

/** Who the mapped ids are, and a picker that adds a line. */
export function MappingPeople({
  text,
  onChange,
}: {
  text: string;
  onChange: (text: string) => void;
}) {
  return (
    <>
      <MappedPeople text={text} />
      <ExtensionAdder onAdd={(line) => onChange(appendLine(text, line))} />
    </>
  );
}
