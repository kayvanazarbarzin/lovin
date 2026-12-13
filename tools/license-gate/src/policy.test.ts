import { describe, expect, it } from 'vitest';
import { findViolations, isLicenseAllowed, type LicensePolicy } from './index.ts';

const allow = new Set(['MIT', 'Apache-2.0']);

describe('isLicenseAllowed', () => {
  it('accepts a plain allowed license', () => {
    expect(isLicenseAllowed('MIT', allow)).toBe(true);
  });
  it('accepts an OR expression when one branch is allowed', () => {
    expect(isLicenseAllowed('(MIT OR WTFPL)', allow)).toBe(true);
  });
  it('rejects an AND expression with a copyleft term', () => {
    expect(isLicenseAllowed('Apache-2.0 AND LGPL-3.0-or-later', allow)).toBe(false);
  });
  it('rejects unknown and empty licenses', () => {
    expect(isLicenseAllowed('Unknown', allow)).toBe(false);
    expect(isLicenseAllowed('', allow)).toBe(false);
  });
  it('binds AND tighter than OR and respects parentheses (T-545 review)', () => {
    expect(isLicenseAllowed('GPL-3.0-only AND (MIT OR Apache-2.0)', allow)).toBe(false);
    expect(isLicenseAllowed('(GPL-3.0-only AND MIT) OR Apache-2.0', allow)).toBe(true);
    expect(isLicenseAllowed('MIT AND Apache-2.0 OR GPL-3.0-only', allow)).toBe(true);
    expect(isLicenseAllowed('GPL-3.0-only OR MIT AND AGPL-3.0-only', allow)).toBe(false);
    expect(isLicenseAllowed('mit or MIT', allow)).toBe(true);
  });
  it('checks WITH as written and refuses malformed expressions', () => {
    const withException = new Set(['Apache-2.0 WITH LLVM-exception']);
    expect(isLicenseAllowed('Apache-2.0 WITH LLVM-exception', withException)).toBe(true);
    expect(isLicenseAllowed('Apache-2.0 WITH LLVM-exception', allow)).toBe(false);
    for (const bad of ['MIT AND', '(MIT', 'MIT)', 'AND MIT', 'MIT Apache-2.0', 'MIT WITH'])
      expect(isLicenseAllowed(bad, allow)).toBe(false);
  });
});

describe('findViolations', () => {
  const policy: LicensePolicy = {
    allow: ['MIT'],
    devExceptions: [{ package: '@img/sharp-*', license: 'LGPL-3.0-or-later', reason: 'test' }],
  };

  it('checks the reviewed license of a corrected label, and only for that package and label', () => {
    const corrected: LicensePolicy = {
      ...policy,
      allow: ['MIT', 'BSD-2-Clause'],
      licenseCorrections: [
        { package: 'duck', license: 'BSD', actual: 'BSD-2-Clause', reason: 'LICENSE text' },
      ],
    };
    const packages = [
      { name: 'duck', license: 'BSD', scope: 'prod' as const },
      { name: 'other', license: 'BSD', scope: 'prod' as const },
    ];
    expect(findViolations(packages, corrected)).toEqual([
      { name: 'other', license: 'BSD', scope: 'prod', rule: 'not-allowed' },
    ]);
  });

  it('AT-20 a GPL-3 package fails the gate', () => {
    const violations = findViolations(
      [{ name: 'gpl-lib', license: 'GPL-3.0-only', scope: 'dev' }],
      policy,
    );
    expect(violations).toEqual([
      { name: 'gpl-lib', license: 'GPL-3.0-only', scope: 'dev', rule: 'not-allowed' },
    ]);
  });

  it('AT-20 an unknown-license prod package fails the gate', () => {
    const violations = findViolations(
      [{ name: 'mystery', license: 'Unknown', scope: 'prod' }],
      policy,
    );
    expect(violations).toHaveLength(1);
  });

  it('lets a reviewed dev exception pass but never in prod', () => {
    const dev = { name: '@img/sharp-libvips', license: 'LGPL-3.0-or-later', scope: 'dev' as const };
    expect(findViolations([dev], policy)).toEqual([]);
    expect(findViolations([{ ...dev, scope: 'prod' }], policy)[0]?.rule).toBe(
      'not-allowed-in-prod',
    );
  });

  it('does not let an exception cover a changed license', () => {
    const changed = { name: '@img/sharp-x', license: 'GPL-3.0-only', scope: 'dev' as const };
    expect(findViolations([changed], policy)).toHaveLength(1);
  });
});
