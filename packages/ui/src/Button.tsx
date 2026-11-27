import type { ButtonHTMLAttributes } from 'react';
import { cx, FOCUS } from './cx.ts';

const VARIANTS = {
  primary: 'bg-brand-600 text-white hover:bg-brand-700',
  secondary: 'border border-line bg-surface text-ink hover:bg-subtle',
  danger: 'bg-danger-600 text-white hover:bg-danger-700',
  ghost: 'text-ink hover:bg-subtle',
} as const;
const SIZES = { md: 'h-10 px-4 text-sm', sm: 'h-8 px-3 text-xs' } as const;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof VARIANTS;
  size?: keyof typeof SIZES;
}

export function Button({
  variant = 'primary',
  size = 'md',
  type = 'button',
  className,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-control font-medium',
        'disabled:cursor-not-allowed disabled:opacity-50',
        FOCUS,
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...props}
    />
  );
}
