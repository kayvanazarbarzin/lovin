import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseMatrix, TEMPLATE_ROLES } from './index.ts';

const CSV = readFileSync(
  resolve(import.meta.dirname, '../../../docs/security/permission-matrix.csv'),
  'utf8',
);
const HEADER = `permission,module,sensitive,${Object.keys(TEMPLATE_ROLES).join()}`;
const EMPTY_CELLS = ','.repeat(15);

describe('parseMatrix on docs/security/permission-matrix.csv', () => {
  const matrix = parseMatrix(CSV);
  const cell = (key: string, role: string) =>
    matrix.permissions.find((p) => p.key === key)?.cells[role];

  it('has 131 permissions × 16 template roles with 519 non-empty cells', () => {
    expect(matrix.permissions).toHaveLength(131);
    expect(matrix.roles).toHaveLength(16);
    const cells = matrix.permissions.flatMap((p) => Object.values(p.cells));
    expect(cells).toHaveLength(519);
    expect(cells.filter((symbol) => symbol === 'X')).toHaveLength(24);
  });

  it('keeps the separation-of-duties denies from docs/security/README.md', () => {
    expect(cell('content.draft.approve', 'content_creator')).toBe('X');
    expect(cell('content.draft.publish', 'content_creator')).toBe('X');
    expect(cell('admin.secrets.rotate', 'sales_agent')).toBe('X');
    const monitor = matrix.permissions.find((p) => p.key === 'cti.supervise.monitor');
    expect(Object.values(monitor?.cells ?? {}).filter((symbol) => symbol !== 'X')).toEqual([]);
    expect(cell('cti.supervise.monitor', 'super_admin')).toBe('X');
  });

  it('uses only module.resource.action keys', () => {
    expect(cell('analytics.data.export', 'super_admin')).toBe('T');
  });
});

describe('parseMatrix rejects', () => {
  it.each([
    [
      'a two-part key',
      `analytics.export,analytics,yes${EMPTY_CELLS},T`,
      /module\.resource\.action/,
    ],
    ['an unknown symbol', `crm.lead.view,crm,no${EMPTY_CELLS},Z`, /unknown scope symbol Z/],
    ['a module that does not match', `crm.lead.view,sales,no${EMPTY_CELLS},T`, /module sales/],
    ['a bad sensitive flag', `crm.lead.view,crm,maybe${EMPTY_CELLS},T`, /sensitive/],
    ['a short row', 'crm.lead.view,crm,no,T', /16 role columns/],
  ])('%s', (_label, line, error) => {
    expect(() => parseMatrix(`${HEADER}\n${line}\n`)).toThrow(error);
  });

  it('a duplicate permission', () => {
    const line = `crm.lead.view,crm,no${EMPTY_CELLS},T`;
    expect(() => parseMatrix(`${HEADER}\n${line}\n${line}`)).toThrow(/line 3: duplicate/);
  });

  it('a header with other roles', () => {
    expect(() => parseMatrix(HEADER.replace('viewer', 'guest'))).toThrow(/header/);
  });
});
