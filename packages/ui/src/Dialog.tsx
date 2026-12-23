'use client';
import { direction, t, type Locale } from '@lavin/i18n';
import * as RadixDialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';
import { Button } from './Button.tsx';

export interface DialogProps {
  /** The element that opens the dialog (Radix trigger); omit for a dialog opened by state. */
  trigger?: ReactNode;
  title: string;
  description?: string;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  locale?: Locale;
}

function CloseButton({ locale }: { locale: Locale }) {
  return (
    <RadixDialog.Close asChild>
      <Button
        variant="ghost"
        size="sm"
        className="absolute end-3 top-3"
        aria-label={t('common.close', {}, locale)}
      >
        <span aria-hidden>×</span>
      </Button>
    </RadixDialog.Close>
  );
}

export function Dialog({
  trigger,
  title,
  description,
  children,
  locale = 'fa',
  ...state
}: DialogProps) {
  return (
    <RadixDialog.Root {...state}>
      {trigger ? <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger> : null}
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 bg-black/40" />
        <RadixDialog.Content
          dir={direction(locale)}
          {...(description ? {} : { 'aria-describedby': undefined })}
          className="fixed inset-0 m-auto h-fit max-h-[85vh] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-control bg-surface p-6 shadow-xl"
        >
          <RadixDialog.Title className="pe-8 text-lg font-semibold text-ink">
            {title}
          </RadixDialog.Title>
          {description ? (
            <RadixDialog.Description className="mt-1 text-sm text-muted">
              {description}
            </RadixDialog.Description>
          ) : null}
          <div className="mt-4">{children}</div>
          <CloseButton locale={locale} />
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
