'use client';
// Asks for what a move needs before it is sent again (T-541): the reason a deal was lost, or the
// note a stage requires. Cancelling leaves the card where the server has it.
import { Button, Dialog } from '@lavin/ui';
import { useId, useState } from 'react';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import type { PendingMove } from './useDealMoves.ts';

function MoveForm(props: { lost: boolean; busy: boolean; onSubmit: (text: string) => void }) {
  const t = useT();
  const id = useId();
  const [text, setText] = useState('');
  const { lost } = props;
  return (
    <form
      className="mt-4 flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim()) props.onSubmit(text.trim());
      }}
    >
      <label htmlFor={id} className="text-sm font-medium">
        {lost ? t('crm.deal.lostReason') : t('crm.deal.note')}
      </label>
      <textarea
        id={id}
        required
        maxLength={lost ? 500 : 2000}
        value={text}
        onChange={(event) => setText(event.target.value)}
        className="min-h-24 rounded-control border border-line p-2 text-sm"
      />
      <div>
        <Button type="submit" disabled={props.busy || !text.trim()}>
          {t('crm.deal.moveConfirm')}
        </Button>
      </div>
    </form>
  );
}

export function DealMoveDialog(props: {
  pending: PendingMove | null;
  stageName: string;
  busy: boolean;
  onSubmit: (text: string) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  if (!props.pending) return null;
  return (
    <Dialog
      locale={locale}
      open
      onOpenChange={(open) => (open ? undefined : props.onCancel())}
      title={t('crm.deal.moveTitle', { stage: props.stageName })}
    >
      <MoveForm
        lost={props.pending.need === 'lost_reason'}
        busy={props.busy}
        onSubmit={props.onSubmit}
      />
    </Dialog>
  );
}
