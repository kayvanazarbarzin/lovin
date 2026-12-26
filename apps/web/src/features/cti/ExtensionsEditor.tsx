'use client';
// Extension → user mapping of one PBX connection (feeds screen pop, T-215).
import { Button } from '@lavin/ui';
import { useEffect, useId, useState, useTransition } from 'react';
import { loadExtensions, saveExtensions } from '../../app/(app)/admin/cti/actions.ts';
import { answerOr, settled } from '../../lib/settled.ts';
import { ctiOutcomeMessage, type CtiOutcome } from './connection-model.ts';
import { MappingPeople } from './ExtensionPeople.tsx';
import { useT } from '../shell/LocaleProvider.tsx';

/** The mapping as text: undefined while it loads, null when it could not be read. */
function useExtensions(connectionId: string) {
  const [value, setValue] = useState<string | null>();
  useEffect(() => {
    void answerOr(loadExtensions(connectionId), () => null).then(setValue);
  }, [connectionId]);
  return [value, setValue] as const;
}

/** Shown instead of an empty editor: saving that would remove every extension. */
function NoMapping({ failed }: { failed: boolean }) {
  const t = useT();
  if (failed) return <p role="alert">{t('common.error')}</p>;
  return <p className="text-sm text-muted">{t('common.loading')}</p>;
}

export function ExtensionsEditor({ connectionId }: { connectionId: string }) {
  const t = useT();
  const [value, setValue] = useExtensions(connectionId);
  const [outcome, setOutcome] = useState<CtiOutcome>();
  const [pending, startTransition] = useTransition();
  const id = useId();
  if (typeof value !== 'string') return <NoMapping failed={value === null} />;
  return (
    <form
      className="flex flex-col gap-2 rounded-control border border-line bg-surface p-6"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => setOutcome(await settled(saveExtensions(connectionId, value))));
      }}
    >
      <label htmlFor={id} className="font-semibold">
        {t('cti.extensions.title')}
      </label>
      <p className="text-sm text-muted">{t('cti.extensions.hint')}</p>
      <textarea
        id={id}
        dir="ltr"
        spellCheck={false}
        rows={6}
        className="rounded-control border border-line bg-surface p-2 font-mono text-sm"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <MappingPeople text={value} onChange={setValue} />
      <div>
        <Button type="submit" disabled={pending}>
          {t('cti.extensions.save')}
        </Button>
      </div>
      <p role="status" className={outcome?.ok === false ? 'text-danger-600' : 'text-success-600'}>
        {outcome ? ctiOutcomeMessage(outcome, t) : null}
      </p>
    </form>
  );
}
