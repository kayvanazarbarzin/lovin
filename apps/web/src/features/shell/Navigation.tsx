'use client';
import { t } from '@lavin/i18n';
import { usePathname } from 'next/navigation';
import { activeHref, type NavigationItem } from '../../lib/navigation.ts';

/** Side navigation; the current page's link carries aria-current. */
export function Navigation({ items }: { items: NavigationItem[] }) {
  const current = activeHref(items, usePathname());
  return (
    <nav aria-label={t('nav.label')} className="flex flex-col gap-1 p-3">
      {items.map((item) => (
        <a
          key={item.href}
          href={item.href}
          aria-current={item.href === current ? 'page' : undefined}
          className="rounded-control px-3 py-2 text-sm text-ink hover:bg-subtle focus-visible:outline-2 focus-visible:outline-focus aria-[current=page]:bg-subtle aria-[current=page]:font-semibold aria-[current=page]:text-brand-700"
        >
          {t(item.label)}
        </a>
      ))}
    </nav>
  );
}
