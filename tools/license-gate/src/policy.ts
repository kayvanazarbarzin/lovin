export interface LicensePolicy {
  allow: string[];
  devExceptions: DevException[];
  /** Reviewed packages whose package.json label is vague; the gate checks `actual` instead. */
  licenseCorrections?: LicenseCorrection[];
}

/** `license` is the label as reported; `actual` the SPDX id read from the package's LICENSE file. */
export interface LicenseCorrection {
  package: string;
  license: string;
  actual: string;
  reason: string;
}

/** A reviewed dev-only package whose license is outside the allowlist. `package` may end with `*`. */
export interface DevException {
  package: string;
  license: string;
  reason: string;
}

export interface InstalledPackage {
  name: string;
  license: string;
  scope: 'prod' | 'dev';
}

export interface Violation extends InstalledPackage {
  rule: 'not-allowed' | 'not-allowed-in-prod';
}

const OPERATORS = new Set(['AND', 'OR', 'WITH', '(', ')']);

/** Where an SPDX expression is being read; a malformed one throws a SyntaxError. */
interface Cursor {
  tokens: string[];
  at: number;
  allow: ReadonlySet<string>;
}

const peek = (cursor: Cursor) => cursor.tokens[cursor.at]?.toUpperCase();

function take(cursor: Cursor, expected?: string): string {
  const token = cursor.tokens[cursor.at];
  const operator = token !== undefined && OPERATORS.has(token.toUpperCase());
  if (token === undefined || (expected ? token !== expected : operator))
    throw new SyntaxError('bad SPDX expression');
  cursor.at += 1;
  return token;
}

function term(cursor: Cursor): boolean {
  if (peek(cursor) === '(') {
    take(cursor, '(');
    const value = either(cursor);
    take(cursor, ')');
    return value;
  }
  const id = take(cursor);
  if (peek(cursor) !== 'WITH') return cursor.allow.has(id);
  cursor.at += 1;
  return cursor.allow.has(`${id} WITH ${take(cursor)}`);
}

function both(cursor: Cursor): boolean {
  let value = term(cursor);
  while (peek(cursor) === 'AND') {
    cursor.at += 1;
    value = term(cursor) && value;
  }
  return value;
}

function either(cursor: Cursor): boolean {
  let value = both(cursor);
  while (peek(cursor) === 'OR') {
    cursor.at += 1;
    value = both(cursor) || value;
  }
  return value;
}

/**
 * SPDX expression check: OR needs one allowed side, AND needs both, AND binds tighter than OR and
 * parentheses group. `X WITH Y` must be allowed as written. A malformed expression is refused.
 */
export function isLicenseAllowed(expression: string, allow: ReadonlySet<string>): boolean {
  const cursor = { tokens: expression.match(/[()]|[^\s()]+/g) ?? [], at: 0, allow };
  try {
    const value = either(cursor);
    return cursor.at === cursor.tokens.length && value;
  } catch {
    return false;
  }
}

function matchesException(pkg: InstalledPackage, exception: DevException): boolean {
  const nameMatches = exception.package.endsWith('*')
    ? pkg.name.startsWith(exception.package.slice(0, -1))
    : pkg.name === exception.package;
  return nameMatches && exception.license === pkg.license;
}

export function findViolations(packages: InstalledPackage[], policy: LicensePolicy): Violation[] {
  const allow = new Set(policy.allow);
  const violations: Violation[] = [];
  for (const pkg of packages) {
    const correction = policy.licenseCorrections?.find(
      (entry) => entry.package === pkg.name && entry.license === pkg.license,
    );
    if (isLicenseAllowed(correction?.actual ?? pkg.license, allow)) continue;
    const excepted = policy.devExceptions.some((exception) => matchesException(pkg, exception));
    if (pkg.scope === 'dev' && excepted) continue;
    violations.push({ ...pkg, rule: excepted ? 'not-allowed-in-prod' : 'not-allowed' });
  }
  return violations;
}
