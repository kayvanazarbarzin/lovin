'use client';
import { Button } from '@lavin/ui';
import { useState, useTransition } from 'react';
import { saveSetting, testSetting } from '../../app/(app)/admin/settings/actions.ts';
import { settled } from '../../lib/settled.ts';
import { OutcomeLine } from './OutcomeLine.tsx';
import type { ActionOutcome } from './outcome.ts';
import { draftOf, parseDraft, type Setting } from './value.ts';
import { ValueField } from './ValueField.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import { useUnsavedValue } from '../shell/useUnsaved.ts';

const INVALID = {
  required: 'settings.invalid.required',
  int: 'settings.invalid.int',
  json: 'settings.invalid.json',
} as const;

function Notes({ setting }: { setting: Setting }) {
  const t = useT();
  return (
    <>
      {setting.sensitivity === 'critical' ? (
        <p className="text-sm text-muted">{t('settings.note.critical')}</p>
      ) : null}
      {setting.requires_restart ? (
        <p className="text-sm text-muted">{t('settings.note.restart')}</p>
      ) : null}
    </>
  );
}

interface ButtonsProps {
  canChange: boolean;
  hasTest: boolean;
  pending: boolean;
  onTest: () => void;
}

function Buttons({ canChange, hasTest, pending, onTest }: ButtonsProps) {
  const t = useT();
  if (!canChange) return <p className="text-sm text-muted">{t('settings.note.readOnly')}</p>;
  return (
    <div className="flex gap-2">
      <Button type="submit" disabled={pending}>
        {t('common.save')}
      </Button>
      {hasTest ? (
        <Button type="button" variant="secondary" disabled={pending} onClick={onTest}>
          {t('settings.action.test')}
        </Button>
      ) : null}
    </div>
  );
}

/** Edit form for one setting: test (when the definition has a test) and save with If-Match. */
export function SettingEditor({ setting, canChange }: { setting: Setting; canChange: boolean }) {
  const t = useT();
  const [draft, setDraft] = useState(() => draftOf(setting));
  const [error, setError] = useState<string>();
  const [outcome, setOutcome] = useState<ActionOutcome>();
  const [pending, startTransition] = useTransition();
  const markSaved = useUnsavedValue(draft);

  function run(action: (value: unknown) => Promise<ActionOutcome>) {
    const parsed = parseDraft(setting.value_type, draft);
    setError(parsed.ok ? undefined : t(INVALID[parsed.error]));
    if (parsed.ok) startTransition(async () => setOutcome(await settled(action(parsed.value))));
  }
  const save = () =>
    run(async (value) => {
      const saved = await settled(saveSetting(setting.key, value, setting.version));
      if (saved.ok) markSaved();
      return saved;
    });
  const test = () => run((value) => testSetting(setting.key, value));

  return (
    <form
      className="flex flex-col gap-4 rounded-control border border-line bg-surface p-6"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <ValueField
        {...{ setting, draft, error }}
        onChange={setDraft}
        disabled={!canChange || pending}
      />
      <Notes setting={setting} />
      <Buttons canChange={canChange} hasTest={setting.has_test} pending={pending} onTest={test} />
      <OutcomeLine outcome={outcome} />
    </form>
  );
}
