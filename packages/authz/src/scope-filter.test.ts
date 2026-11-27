import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { scopeFilter, type Access, type Grant } from './index.ts';

const TENANT = randomUUID();
const USER = randomUUID();
const TEAM = randomUUID();
const UNIT = randomUUID();
const LEAD = 'crm.lead.view';
const ALL_COLUMNS = {
  columns: {
    tenant: 'l.tenant_id',
    businessUnit: 'l.business_unit_id',
    team: 'l.team_id',
    assignee: 'l.assignee_id',
    owner: 'l.owner_id',
  },
};

function access(grants: Grant[] | undefined, userId: string | null = USER): Access {
  return {
    tenantId: TENANT,
    userId,
    teamIds: [],
    grants: grants ? { [LEAD]: grants } : {},
    redactions: {},
  };
}

describe('scopeFilter', () => {
  it('matches nothing when the permission is not granted', () => {
    expect(scopeFilter(access(undefined), LEAD, ALL_COLUMNS)).toEqual({
      text: 'FALSE',
      values: [],
    });
  });

  it('tenant-wide grant: tenant condition only', () => {
    expect(scopeFilter(access([[]]), LEAD, ALL_COLUMNS)).toEqual({
      text: '(l.tenant_id = $1)',
      values: [TENANT],
    });
  });

  it.each([
    [[{ scope: 'business_unit', ids: [UNIT] }], 'l.business_unit_id = ANY($2)', [UNIT]],
    [[{ scope: 'team', ids: [TEAM] }], 'l.team_id = ANY($2)', [TEAM]],
    [[{ scope: 'assigned' }], 'l.assignee_id = $2', USER],
    [[{ scope: 'own' }], 'l.owner_id = $2', USER],
  ] satisfies [Grant, string, unknown][])('%j', (grant, condition, value) => {
    expect(scopeFilter(access([grant]), LEAD, ALL_COLUMNS)).toEqual({
      text: `(l.tenant_id = $1 AND ((${condition})))`,
      values: [TENANT, value],
    });
  });

  it('ANDs restrictions of one grant, ORs grants, numbers from firstParameter', () => {
    const grants: Grant[] = [
      [{ scope: 'team', ids: [TEAM] }, { scope: 'own' }],
      [{ scope: 'assigned' }],
    ];
    expect(scopeFilter(access(grants), LEAD, { ...ALL_COLUMNS, firstParameter: 3 })).toEqual({
      text: '(l.tenant_id = $3 AND ((l.team_id = ANY($4) AND l.owner_id = $5) OR (l.assignee_id = $6)))',
      values: [TENANT, [TEAM], USER, USER],
    });
  });

  it('a grant needing a column the table lacks matches nothing and adds no parameters', () => {
    const grants: Grant[] = [
      [{ scope: 'team', ids: [TEAM] }, { scope: 'own' }],
      [{ scope: 'assigned' }],
    ];
    const filter = scopeFilter(access(grants), LEAD, {
      columns: { tenant: 'tenant_id', team: 'team_id', assignee: 'assignee_id' },
    });
    expect(filter).toEqual({
      text: '(tenant_id = $1 AND (FALSE OR (assignee_id = $2)))',
      values: [TENANT, USER],
    });
  });

  it('own/assigned never match without a user id', () => {
    const filter = scopeFilter(access([[{ scope: 'own' }]], null), LEAD, ALL_COLUMNS);
    expect(filter).toEqual({ text: '(l.tenant_id = $1 AND (FALSE))', values: [TENANT] });
  });

  it.each(['tenant_id; DROP TABLE x', 'Tenant', '"tenant_id"', 'a.b.c'])(
    'rejects column name %s',
    (column) => {
      expect(() => scopeFilter(access([[]]), LEAD, { columns: { tenant: column } })).toThrow(
        /invalid column/,
      );
    },
  );
});
