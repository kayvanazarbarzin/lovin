import { describe, expect, it } from 'vitest';
import { totp } from './totp.ts';

// RFC 6238 Appendix B, SHA-1 seed.
const SEED = '12345678901234567890';

describe('totp', () => {
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
  ])('matches the RFC 6238 vector at t=%i', (seconds, expected) => {
    expect(totp(SEED, seconds * 1000, 0, 8)).toBe(expected);
  });

  it('defaults to 6 digits and can target the next window', () => {
    expect(totp(SEED, 59_000)).toBe('287082');
    expect(totp(SEED, 29_000, 1)).toBe(totp(SEED, 59_000));
  });
});
