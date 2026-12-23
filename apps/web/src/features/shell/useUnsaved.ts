'use client';
// Leaving an editor with typed but unsaved changes asks first (T-607), with the browser's own words.
import { useEffect, useState } from 'react';

/** Asks before the page is left while `dirty`. */
export function useUnsavedWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [dirty]);
}

/**
 * The same for a form held in one value: unsaved once it differs from the value last saved. Call
 * the returned function after a successful save; it keeps the value that was sent.
 */
export function useUnsavedValue(value: unknown) {
  const current = JSON.stringify(value);
  const [saved, setSaved] = useState(current);
  useUnsavedWarning(current !== saved);
  return () => setSaved(current);
}
