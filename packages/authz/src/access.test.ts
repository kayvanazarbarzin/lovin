import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AuthzDeniedError, buildAccess, hasPermission, requirePermission } from './index.ts';
import type { OrgContext, PermissionRow } from './index.ts';

const TENANT = randomUUID();
const USER = randomUUID();
const BU = randomUUID();
const TEAMS = [randomUUID(), randomUUID()];
const org: OrgContext = { userId: USER, businessUnitId: BU, teamIds: TEAMS };
const LEAD = 'crm.lead.view';

function row(overrides: Partial<PermissionRow> = {}): PermissionRow {
  return {
    permission: LEAD,
    effect: 'allow',
    permissionScope: 'tenant',
    maxScope: 'global',
    bindingScope: 'tenant',
    bindingScopeId: null,
    ...overrides,
  };
}

function access(rows: PermissionRow[], context: OrgContext | null = org) {
  return buildAccess({ tenantId: TENANT, org: context, rows, fieldPolicies: [] });
}

describe('buildAccess: one grant per scope type', () => {
  it.each([
    ['global', []],
    ['tenant', []],
    ['business_unit', [{ scope: 'business_unit', ids: [BU] }]],
    ['team', [{ scope: 'team', ids: TEAMS }]],
    ['assigned', [{ scope: 'assigned' }]],
    ['own', [{ scope: 'own' }]],
  ] as const)('role permission scope %s', (scope, restrictions) => {
    const result = access([row({ permissionScope: scope })]);
    expect(result.grants[LEAD]).toEqual([restrictions]);
    expect(result.userId).toBe(USER);
    expect(hasPermission(result, LEAD)).toBe(true);
  });

  it('binding scoped to a fixed team narrows a tenant-wide permission to that team', () => {
    const team = randomUUID();
    const result = access([row({ bindingScope: 'team', bindingScopeId: team })]);
    expect(result.grants[LEAD]).toEqual([[{ scope: 'team', ids: [team] }]]);
  });

  it('binding scoped to a business unit and a team permission need both', () => {
    const unit = randomUUID();
    const result = access([
      row({ permissionScope: 'team', bindingScope: 'business_unit', bindingScopeId: unit }),
    ]);
    expect(result.grants[LEAD]).toEqual([
      [
        { scope: 'team', ids: TEAMS },
        { scope: 'business_unit', ids: [unit] },
      ],
    ]);
  });

  it('binding with a relative scope (own) narrows like a permission scope', () => {
    const result = access([row({ permissionScope: 'team', bindingScope: 'own' })]);
    expect(result.grants[LEAD]).toEqual([[{ scope: 'team', ids: TEAMS }, { scope: 'own' }]]);
  });

  it('permission max_scope clamps the grant; an unknown max_scope grants nothing', () => {
    expect(access([row({ maxScope: 'assigned' })]).grants[LEAD]).toEqual([[{ scope: 'assigned' }]]);
    expect(hasPermission(access([row({ maxScope: 'galaxy' })]), LEAD)).toBe(false);
  });
});

describe('buildAccess: combining and denying', () => {
  it('grants from several bindings are alternatives, duplicates are dropped', () => {
    const result = access([
      row({ permissionScope: 'own' }),
      row({ permissionScope: 'assigned' }),
      row({ permissionScope: 'own' }),
    ]);
    expect(result.grants[LEAD]).toEqual([[{ scope: 'own' }], [{ scope: 'assigned' }]]);
  });

  it('a tenant-wide grant absorbs narrower ones', () => {
    const result = access([
      row({ permissionScope: 'own' }),
      row(),
      row({ permissionScope: 'team' }),
    ]);
    expect(result.grants[LEAD]).toEqual([[]]);
  });

  it('explicit deny wins over any allow, whatever its scope', () => {
    const result = access([
      row(),
      row({ effect: 'deny', bindingScope: 'team', bindingScopeId: randomUUID() }),
      row({ permission: 'crm.lead.edit' }),
    ]);
    expect(hasPermission(result, LEAD)).toBe(false);
    expect(Object.keys(result.grants)).toEqual(['crm.lead.edit']);
    expect(() => requirePermission(result, LEAD)).toThrow(AuthzDeniedError);
    expect(() => requirePermission(result, 'crm.lead.edit')).not.toThrow();
  });

  it('default deny: unknown and prototype keys are not granted', () => {
    const result = access([row()]);
    expect(hasPermission(result, 'crm.lead.delete')).toBe(false);
    expect(hasPermission(result, 'constructor')).toBe(false);
    expect(hasPermission(result, '__proto__')).toBe(false);
  });

  it('without an org context (service or unsynced user) only unit-free grants survive', () => {
    const result = access(
      [
        row({ permission: 'a.b.tenant' }),
        row({ permission: 'a.b.unit', permissionScope: 'business_unit' }),
        row({ permission: 'a.b.team', permissionScope: 'team' }),
        row({ permission: 'a.b.assigned', permissionScope: 'assigned' }),
        row({ permission: 'a.b.own', bindingScope: 'own' }),
      ],
      null,
    );
    expect(Object.keys(result.grants)).toEqual(['a.b.tenant']);
    expect(result.userId).toBeNull();
  });

  it('a user without teams or business unit gets nothing from team/unit scopes', () => {
    const lonely = { userId: USER, businessUnitId: null, teamIds: [] };
    const result = access(
      [
        row({ permissionScope: 'team' }),
        row({ permission: 'x.y.z', permissionScope: 'business_unit' }),
      ],
      lonely,
    );
    expect(result.grants).toEqual({});
  });
});

describe('buildAccess: field policies', () => {
  it('redacts fields whose required permission is not granted', () => {
    const result = buildAccess({
      tenantId: TENANT,
      org,
      rows: [row({ permission: 'crm.contact.view_pii' })],
      fieldPolicies: [
        {
          entity: 'crm.contact',
          field: 'phone',
          requiredPermission: 'crm.contact.view_pii',
          mode: 'mask',
        },
        {
          entity: 'crm.contact',
          field: 'national_id',
          requiredPermission: 'crm.contact.export',
          mode: 'hide',
        },
        {
          entity: 'crm.lead',
          field: 'mobile',
          requiredPermission: 'crm.lead.export',
          mode: 'mask',
        },
      ],
    });
    expect(result.redactions).toEqual({
      'crm.contact': { national_id: 'hide' },
      'crm.lead': { mobile: 'mask' },
    });
  });
});
