import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseMatrix, TEMPLATE_ROLES } from './index.ts';

const CSV = readFileSync(
  resolve(import.meta.dirname, '../../../docs/security/permission-matrix.csv'),
  'utf8',
);
const HEADER = `permission,module,sensitive,${Object.keys(TEMPLATE_ROLES).join()}`;
const EMPTY_CELLS = ','.repeat(16);

describe('parseMatrix on docs/security/permission-matrix.csv', () => {
  const matrix = parseMatrix(CSV);
  const cell = (key: string, role: string) =>
    matrix.permissions.find((p) => p.key === key)?.cells[role];

  it('has 138 permissions × 17 template roles with 553 non-empty cells', () => {
    expect(matrix.permissions).toHaveLength(138);
    expect(matrix.roles).toHaveLength(17);
    const cells = matrix.permissions.flatMap((p) => Object.values(p.cells));
    expect(cells).toHaveLength(553);
    expect(cells.filter((symbol) => symbol === 'X')).toHaveLength(24);
  });

  it('keeps the separation-of-duties denies from docs/security/README.md', () => {
    expect(cell('content.draft.approve', 'content_creator')).toBe('X');
    expect(cell('content.draft.publish', 'content_creator')).toBe('X');
    expect(cell('admin.secrets.rotate', 'sales_agent')).toBe('X');
  });

  it('gives live call monitoring to the role made for it only, which holds nothing else (T-627)', () => {
    const monitor = matrix.permissions.find((p) => p.key === 'cti.supervise.monitor');
    expect(monitor).toMatchObject({ sensitive: true });
    expect(monitor?.cells).toEqual({
      super_admin: 'X',
      security_admin: 'X',
      system_admin: 'X',
      call_monitor: 'M',
    });
    const held = matrix.permissions.filter((p) => p.cells['call_monitor']);
    expect(held.map((p) => p.key)).toEqual(['cti.supervise.monitor']);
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
    ['a short row', 'crm.lead.view,crm,no,T', /17 role columns/],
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
