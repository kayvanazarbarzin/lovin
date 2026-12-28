import { translator } from '@lavin/i18n';
import { afterEach, expect, it, vi } from 'vitest';
import { failurePage, signInFailurePage, upstreamFailurePage } from './failure-page.ts';
import { getLocaleAndT } from './locale.ts';

vi.mock('./locale.ts', () => ({ getLocaleAndT: vi.fn() }));
const speak = (locale: 'fa' | 'en', overrides = {}) =>
  vi.mocked(getLocaleAndT).mockResolvedValue({ locale, t: translator(locale, overrides) });

afterEach(() => vi.restoreAllMocks());

it('says what the API said, and 502 for everything it did not say', async () => {
  speak('fa');
  const statusFor = async (status: number) =>
    (await upstreamFailurePage(new Response(null, { status }))).status;
  expect(await Promise.all([404, 410, 429, 400, 500, 503].map(statusFor))).toEqual([
    404, 410, 429, 502, 502, 502,
  ]);
  expect((await upstreamFailurePage(null)).status).toBe(502);
});

it('offers a new try only where it can help, in the language of the user', async () => {
  speak('en');
  const later = await (await failurePage(503)).text();
  expect(later).toContain('<html lang="en" dir="ltr">');
  expect(later).toContain('<a href="">Try again</a>');
  for (const status of [404, 410] as const)
    expect(await (await failurePage(status)).text()).not.toContain('<a ');
});

it('shows the markup in a text a tenant wrote as text', async () => {
  speak('fa', { 'pageNotFound.text': '<script>alert(1)</script> & more' });
  const html = await (await failurePage(404)).text();
  expect(html).not.toContain('<script>');
  expect(html).toContain('&#60;script&#62;alert(1)&#60;/script&#62; &#38; more');
});

it('logs why sign-in is away, without the values an error carries', async () => {
  speak('fa');
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const error = Object.assign(new Error('fetch failed', { cause: new Error('refused') }), {
    command: { args: ['the-secret-state'] },
  });
  expect((await signInFailurePage(error)).status).toBe(503);
  expect(log.mock.calls).toEqual([['sign-in unavailable:', 'fetch failed', 'refused']]);
});
