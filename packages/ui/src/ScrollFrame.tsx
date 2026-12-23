'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Frame of a table that scrolls sideways when it is wider than the page. Only then it is a Tab
 * stop, so the arrow keys can scroll it; a page of tables that fit gets no extra stops.
 * `relative` keeps screen-reader-only text of the cells inside the frame's scroll area.
 */
export function ScrollFrame({ children }: { children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setScrolls(element.scrollWidth > element.clientWidth),
    );
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={frame}
      tabIndex={scrolls ? 0 : undefined}
      className="relative overflow-x-auto rounded-control border border-line bg-surface"
    >
      {children}
    </div>
  );
}
