'use client';
// The "audit again" button of the SEO report (T-512); the audit also re-runs by itself whenever a
// landing version is approved or a lead form or campaign changes.
import { useRouter } from 'next/navigation';
import { rerunSeoAudit } from '../../app/(app)/marketing/seo/actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { FormShell, useAction } from './FormShell.tsx';

export function SeoRerun() {
  const t = useT();
  const router = useRouter();
  const action = useAction();
  return (
    <FormShell
      label={t('seo.rerun.form')}
      submit={t('seo.rerun')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={() => void action.run(rerunSeoAudit, () => router.refresh())}
      inline
    >
      {null}
    </FormShell>
  );
}
