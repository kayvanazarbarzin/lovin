// T-618: on a CI runner the other worker's containers add and remove addresses of the host, and
// Chromium then drops the requests that are still connecting (`net::ERR_NETWORK_CHANGED`). A page
// that loses one script file this way never hydrates, and its test waits for nothing.
import type { BrowserContext } from '@playwright/test';

/** Runs in the page before its own scripts: a lost script or style file is asked for again, three
 * times at most. The page hears only of the last try, so a file that is really missing still fails.
 */
function askAgain() {
  const tries = new WeakMap<Element, { original: Element; attempt: number }>();
  const addressOf = (target: EventTarget | null) => {
    if (target instanceof HTMLScriptElement) return target.src;
    return target instanceof HTMLLinkElement && target.rel === 'stylesheet' ? target.href : '';
  };
  const onError = (event: Event) => {
    if (!event.isTrusted || !addressOf(event.target).includes('/_next/static/')) return;
    const lost = event.target as Element;
    const { original, attempt } = tries.get(lost) ?? { original: lost, attempt: 0 };
    if (attempt === 3) {
      original.dispatchEvent(new Event('error'));
      return;
    }
    event.stopImmediatePropagation();
    const next = document.createElement(lost.localName);
    for (const { name, value } of lost.attributes) next.setAttribute(name, value);
    next.addEventListener('load', () => original.dispatchEvent(new Event('load')));
    tries.set(next, { original, attempt: attempt + 1 });
    setTimeout(() => document.head.append(next), attempt * 200);
  };
  // Errors of files do not bubble; the window hears them first in the capture phase.
  window.addEventListener('error', onError, true);
}

const prepared = new WeakSet<BrowserContext>();

/** Every page of `context` asks again for the script and style files it loses, from its next
 * navigation on. */
export async function askAgainForLostFiles(context: BrowserContext) {
  if (prepared.has(context)) return;
  prepared.add(context);
  await context.addInitScript(askAgain);
}
