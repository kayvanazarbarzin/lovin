// The page of a route that has no page of its own and cannot do what was asked: sign-in, a printed
// short link, the PDF of a customer link (T-624). Before, the answer was empty and the browser put
// its own page there. The page needs no script, no session and no other file, so it also comes when
// the rest is away. Address and status stay, so "try again" opens the same link.
import { direction, type MessageKey } from '@lavin/i18n';
import { getLocaleAndT } from './locale.ts';

type FailureStatus = 404 | 410 | 429 | 502 | 503;

const NOT_FOUND: [MessageKey, MessageKey] = ['pageNotFound.title', 'pageNotFound.text'];
const ENDED: [MessageKey, MessageKey] = ['documentLink.title', 'documentLink.gone'];
const LATER: [MessageKey, MessageKey] = ['pageError.title', 'pageError.later'];

/** The look of `app/error.tsx`; colours as in packages/ui/src/styles.css. */
const STYLE = `
body{margin:0;background:#f3f4f6;color:#111827;font:1rem/1.5 Vazirmatn,system-ui,sans-serif}
main{max-width:42rem;margin:0 auto;padding:1.5rem;box-sizing:border-box}
h1{margin:0;font-size:1.5rem;line-height:2rem}
p{margin:1rem 0}
a{display:inline-block;padding:.625rem 1rem;border-radius:.5rem;background:#0f766e;color:#fff;font-size:.875rem;line-height:1.25rem;font-weight:500;text-decoration:none}
a:hover{background:#115e59}
a:focus-visible{outline:2px solid #2563eb;outline-offset:2px}`;

/** A tenant writes its own texts (T-344); here no React keeps them from being read as HTML. */
const escaped = (text: string) => text.replace(/[&<>]/gu, (sign) => `&#${sign.charCodeAt(0)};`);

export async function failurePage(status: FailureStatus) {
  const { locale, t: translate } = await getLocaleAndT();
  const t = (key: MessageKey) => escaped(translate(key));
  const [title, text] = status === 404 ? NOT_FOUND : status === 410 ? ENDED : LATER;
  // An empty `href` is the address itself.
  const again = title === LATER[0] ? `<a href="">${t('pageError.retry')}</a>` : '';
  const html = `<!doctype html>
<html lang="${locale}" dir="${direction(locale)}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t(title)}</title><style>${STYLE}</style></head>
<body><main><h1>${t(title)}</h1><p>${t(text)}</p>${again}</main></body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    },
  });
}

/** For an API answer that is no success, or none at all (`null`): only its own 404 is a 404. */
export function upstreamFailurePage(response: Response | null) {
  const told = ([404, 410, 429] as const).find((status) => status === response?.status);
  return failurePage(told ?? 502);
}

/** Sign-in cannot go on: the session store or the sign-in server is away. */
export function signInFailurePage(error: unknown) {
  // Messages only: an error of the session store carries the values that were being saved.
  const { message, cause } = error as Error;
  console.error('sign-in unavailable:', message, cause instanceof Error ? cause.message : '');
  return failurePage(503);
}
