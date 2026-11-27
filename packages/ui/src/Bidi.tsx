import type { ReactNode } from 'react';

/** Isolates a run whose direction differs from the page (English names, links, codes, numbers
 * next to Persian) so it cannot reorder its neighbours (frontend rules, AT-11). */
export function Bidi({ children, dir }: { children: ReactNode; dir?: 'ltr' | 'rtl' }) {
  return <bdi dir={dir}>{children}</bdi>;
}
