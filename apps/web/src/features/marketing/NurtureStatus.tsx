'use client';
// Activate or pause a nurture program (T-515); a paused program's enrolments wait.
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { setNurtureStatus } from '../../app/(app)/marketing/nurture/actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { useAction } from './FormShell.tsx';

export function NurtureStatus({ id, status }: { id: string; status: string }) {
  const t = useT();
  const router = useRouter();
  const action = useAction();
  const step = status === 'active' ? 'pause' : 'activate';
  return (
    <div className="flex flex-col gap-1">
      <Button
        type="button"
        variant="secondary"
        disabled={action.busy}
        onClick={() =>
          void action.run(
            () => setNurtureStatus(id, step),
            () => router.refresh(),
          )
        }
      >
        {t(`nurture.${step}`)}
      </Button>
      <p role="status" aria-live="polite">
        {action.notice}
      </p>
    </div>
  );
}
