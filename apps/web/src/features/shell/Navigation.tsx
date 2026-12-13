'use client';
import { usePathname } from 'next/navigation';
import { activeHref, type NavigationItem } from '../../lib/navigation.ts';
import { useT } from './LocaleProvider.tsx';

const LINK =
  'rounded-control px-3 py-2 text-sm text-ink hover:bg-subtle focus-visible:outline-2 focus-visible:outline-focus aria-[current=page]:bg-subtle aria-[current=page]:font-semibold aria-[current=page]:text-brand-700';

/** A plugin's own page (T-547): its name comes from the plugin, not from Lavin's messages. */
export interface PluginLink {
  href: string;
  name: string;
}

/** Side navigation; the current page's link carries aria-current. */
export function Navigation({
  items,
  plugins = [],
}: {
  items: NavigationItem[];
  plugins?: PluginLink[];
}) {
  const path = usePathname();
  const current = activeHref(items, path);
  const t = useT();
  return (
    <nav aria-label={t('nav.label')} className="flex flex-col gap-1 p-3">
      {items.map((item) => (
        <a
          key={item.href}
          href={item.href}
          aria-current={item.href === current ? 'page' : undefined}
          className={LINK}
        >
          {t(item.label)}
        </a>
      ))}
      {plugins.length > 0 ? (
        <p className="mt-3 px-3 text-xs font-semibold text-muted">{t('plugins.title')}</p>
      ) : null}
      {plugins.map((plugin) => (
        <a
          key={plugin.href}
          href={plugin.href}
          aria-current={plugin.href === path ? 'page' : undefined}
          className={LINK}
        >
          {plugin.name}
        </a>
      ))}
    </nav>
  );
}
