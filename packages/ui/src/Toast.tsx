'use client';
import { t, type Locale } from '@lavin/i18n';
import * as RadixToast from '@radix-ui/react-toast';
import type { ReactNode } from 'react';
import { cx, FOCUS } from './cx.ts';

const TONES = {
  info: 'border-line',
  success: 'border-success-600',
  error: 'border-danger-600',
} as const;

export function ToastProvider({
  children,
  locale = 'fa',
}: {
  children: ReactNode;
  locale?: Locale;
}) {
  return (
    <RadixToast.Provider swipeDirection={locale === 'fa' ? 'left' : 'right'}>
      {children}
      <RadixToast.Viewport className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] end-4 z-50 flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-2" />
    </RadixToast.Provider>
  );
}

export interface ToastProps {
  title: string;
  description?: string;
  tone?: keyof typeof TONES;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  locale?: Locale;
}

/** Errors are announced assertively (`foreground`); other toasts politely. */
export function Toast({ title, description, tone = 'info', locale = 'fa', ...state }: ToastProps) {
  return (
    <RadixToast.Root
      type={tone === 'error' ? 'foreground' : 'background'}
      className={cx(
        'relative rounded-control border-s-4 bg-surface p-4 pe-10 break-words text-ink shadow-lg',
        TONES[tone],
      )}
      {...state}
    >
      <RadixToast.Title className="text-sm font-semibold">{title}</RadixToast.Title>
      {description ? (
        <RadixToast.Description className="mt-1 text-sm text-muted">
          {description}
        </RadixToast.Description>
      ) : null}
      <RadixToast.Close
        aria-label={t('toast.dismiss', {}, locale)}
        className={cx('absolute end-2 top-2 rounded px-2 text-muted hover:bg-subtle', FOCUS)}
      >
        <span aria-hidden>×</span>
      </RadixToast.Close>
    </RadixToast.Root>
  );
}
