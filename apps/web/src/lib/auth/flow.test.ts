import { describe, expect, it } from 'vitest';
import { loadWebConfig } from '../config.ts';
import { csrfValid, safeReturnTo } from './flow.ts';
import type { Session } from './store.ts';

const web = new URL('https://crm.lavin.test');
const session = { csrf: 'token-abc' } as Session;

describe('BFF guards', () => {
  it.each([
    ['/admin/settings?tab=1', '/admin/settings?tab=1'],
    ['//evil.example/x', '/'],
    ['https://evil.example', '/'],
    [String.raw`/\evil.example`, '/'],
    [null, '/'],
  ])('returnTo %s → %s', (input, expected) => {
    expect(safeReturnTo(input)).toBe(expected);
  });

  it('CSRF needs the same origin and the exact token', () => {
    expect(csrfValid({ origin: web.origin, token: 'token-abc', session, webUrl: web })).toBe(true);
    expect(csrfValid({ origin: null, token: 'token-abc', session, webUrl: web })).toBe(false);
    expect(csrfValid({ origin: web.origin, token: 'token-abd', session, webUrl: web })).toBe(false);
    expect(csrfValid({ origin: web.origin, token: 'token-abc', session: null, webUrl: web })).toBe(
      false,
    );
  });

  it('configuration names missing variables without their values', () => {
    expect(() =>
      loadWebConfig({ LAVIN_WEB_URL: 'http://localhost:3000' } as unknown as NodeJS.ProcessEnv),
    ).toThrow(/KEYCLOAK_WEB_CLIENT_SECRET, VALKEY_PASSWORD/);
  });
});
