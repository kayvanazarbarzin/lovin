// Both functions run in the browser from their source text, so they may use nothing from outside
// their own bodies.

/** Shows `MissingFiles`; its button works without React. */
function showNotice() {
  const notice = document.getElementById('missing-files');
  notice?.removeAttribute('hidden');
  notice?.querySelector('button')?.addEventListener('click', () => location.reload());
}

function askAgainForLostFiles(onLostForGood: () => void) {
  const waits = [200, 1000, 3000, 10_000];
  const tries = new WeakMap<HTMLElement, { original: HTMLElement; count: number }>();
  const isFile = (node: HTMLElement) => {
    const { src, noModule, rel, href } = node as HTMLScriptElement & HTMLLinkElement;
    const url = node.localName === 'script' ? !noModule && src : rel === 'stylesheet' && href;
    return Boolean(url && url.includes('/_next/static/'));
  };
  const giveUp = (original: HTMLElement) => {
    onLostForGood();
    // Told of the loss, the program would put its error page in place of a page just opened.
    const partOfPage = original.localName === 'script' && !original.hasAttribute('data-webpack');
    if (!partOfPage) original.dispatchEvent(new Event('error'));
  };
  const askAgain = (lost: HTMLElement) => {
    const { original, count } = tries.get(lost) ?? { original: lost, count: 0 };
    if (count === waits.length) return giveUp(original);
    const next = document.createElement(lost.localName);
    for (const { name, value } of lost.attributes) next.setAttribute(name, value);
    next.addEventListener('load', () => original.dispatchEvent(new Event('load')));
    tries.set(next, { original, count: count + 1 });
    setTimeout(() => lost.after(next), waits[count]);
  };
  // Files above this script may have come or gone already: nobody can ask them which.
  const silent = new Set([...document.querySelectorAll<HTMLElement>('script,link')].filter(isFile));
  const ran = (window as { webpackChunk_N_E?: unknown[] }).webpackChunk_N_E?.length ?? 0;
  const listen = (event: Event) => {
    const file = event.target as HTMLElement;
    if (!event.isTrusted || !isFile(file)) return;
    silent.delete(file);
    if (event.type === 'load') return;
    event.stopImmediatePropagation();
    askAgain(file);
  };
  document.addEventListener('load', listen, true);
  document.addEventListener('error', listen, true);
  addEventListener('load', () => {
    const scripts = [...silent].filter((file) => file.localName === 'script');
    if (scripts.length <= ran) for (const script of scripts) silent.delete(script);
    // Only a style sheet that is there has a `sheet`.
    for (const file of silent) if (!(file as HTMLLinkElement).sheet) askAgain(file);
  });
}

/**
 * Inline script of the root layout (T-621). A browser asks for a file once: a page that loses one
 * of its scripts on the way looks finished, but no button works until it is loaded again. The
 * script asks for a lost script or style file again, four times in about 15 seconds, and tells
 * whoever waits for it when it is there (React and Next's loader listen at the first element).
 * After the last try it shows the notice `MissingFiles`.
 *
 * React writes the files before any inline script, and a style sheet holds inline scripts back, so
 * a file may be lost before the script can listen. Every script file enters itself in Next's list
 * when it runs: more files without a word than entries means that some never ran, and all of them
 * are asked for again. That is safe, because Next's loader skips a file it already has.
 */
export const LOST_FILES = `(${askAgainForLostFiles.toString()})(${showNotice.toString()})`;
