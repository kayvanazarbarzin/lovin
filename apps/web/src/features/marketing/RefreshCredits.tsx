'use client';
// The "recompute now" button of the attribution figures (T-506); the worker also recomputes them
// every hour. On success the page reloads its data.
import { useRouter } from 'next/navigation';
import { refreshAttribution } from '../../app/(app)/marketing/roi/actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { FormShell, useAction } from './FormShell.tsx';

export function RefreshCredits() {
  const t = useT();
  const router = useRouter();
  const action = useAction();
  const refresh = () => void action.run(refreshAttribution, () => router.refresh());
  return (
    <FormShell
      label={t('attribution.refresh.form')}
      submit={t('attribution.refresh')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={refresh}
      inline
    >
      {null}
    </FormShell>
  );
}
