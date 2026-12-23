'use client';
import { t, type Locale } from '@lavin/i18n';
import { useState } from 'react';
import { Button, type ButtonProps } from './Button.tsx';
import { Dialog } from './Dialog.tsx';

export interface ConfirmButtonProps extends Omit<ButtonProps, 'onClick'> {
  /** The question, naming what is affected. */
  question: string;
  /** What follows, and whether it can be undone. */
  consequence: string;
  /** The action's own name, repeated on the button that carries it out. */
  action: string;
  onConfirm: () => void;
  locale?: Locale;
}

/** A button for an action that takes something away: it asks once before it acts. */
export function ConfirmButton(props: ConfirmButtonProps) {
  const { question, consequence, action, onConfirm, locale = 'fa', ...button } = props;
  const [open, setOpen] = useState(false);
  const confirm = () => {
    setOpen(false);
    onConfirm();
  };
  return (
    <Dialog
      locale={locale}
      open={open}
      onOpenChange={setOpen}
      title={question}
      description={consequence}
      trigger={
        <Button variant="secondary" {...button}>
          {button.children ?? action}
        </Button>
      }
    >
      <div className="flex flex-wrap gap-2">
        <Button variant="danger" onClick={confirm}>
          {action}
        </Button>
        <Button variant="secondary" onClick={() => setOpen(false)}>
          {t('common.cancel', {}, locale)}
        </Button>
      </div>
    </Dialog>
  );
}
