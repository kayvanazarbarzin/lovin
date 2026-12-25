'use client';
// The approval of a broadcast by a second person (T-614): asks once, since messages cannot be
// called back.
import { formatNumber } from '@lavin/i18n';
import { Button, Dialog } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { approveBroadcast } from '../../app/(app)/broadcasts/actions.ts';
import { useAction } from '../marketing/FormShell.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

export function ApproveBroadcast({ id, count }: { id: string; count: number }) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const { busy, notice, run } = useAction();
  const [open, setOpen] = useState(false);
  const approve = () => {
    setOpen(false);
    void run(
      () => approveBroadcast(id),
      () => router.refresh(),
    );
  };
  return (
    <div className="flex flex-col items-start gap-2">
      <Dialog
        locale={locale}
        open={open}
        onOpenChange={setOpen}
        title={t('broadcast.approve.question', { count: formatNumber(count, locale) })}
        description={t('broadcast.approve.consequence')}
        trigger={<Button disabled={busy}>{t('broadcast.approve')}</Button>}
      >
        <div className="flex flex-wrap gap-2">
          <Button onClick={approve}>{t('broadcast.approve.confirm')}</Button>
          <Button variant="secondary" onClick={() => setOpen(false)}>
            {t('common.cancel')}
          </Button>
        </div>
      </Dialog>
      <p role="status" aria-live="polite" className="text-sm">
        {notice}
      </p>
    </div>
  );
}
