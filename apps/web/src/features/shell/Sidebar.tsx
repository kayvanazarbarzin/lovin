'use client';
// The side column of the shell: always there from the `md` width up; on a phone a button opens it
// above the page (T-607), so the page keeps the whole width.
import { Button } from '@lavin/ui';
import { useId, useState, type ReactNode } from 'react';
import { useT } from './LocaleProvider.tsx';

export function Sidebar({ children }: { children: ReactNode }) {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <aside className="border-line bg-surface max-md:border-b md:w-60 md:shrink-0 md:border-e">
      <Button
        variant="ghost"
        className="w-full md:hidden"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        {t(open ? 'nav.close' : 'nav.open')}
      </Button>
      <div id={id} className={open ? '' : 'max-md:hidden'}>
        {children}
      </div>
    </aside>
  );
}
