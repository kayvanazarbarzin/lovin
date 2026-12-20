import { randomUUID } from 'node:crypto';
import type { Access } from '@lavin/authz';
import { describe, expect, it } from 'vitest';
import {
  fromCorteza,
  inScope,
  scopeQuery,
  toCorteza,
  type CortezaModule,
  type CrmRecord,
} from './index.ts';
import { searchText } from './repository.ts';

const tenant = randomUUID();
const user = randomUUID();
const [teamA, teamB] = [randomUUID(), randomUUID()];
const access = (grants: Access['grants']): Access => ({
  tenantId: tenant,
  userId: user,
  teamIds: [teamA],
  grants,
  redactions: {},
});
const record = (
  teamId: string,
  ownerUserId = randomUUID(),
  businessUnitId: string | null = null,
): CrmRecord => ({
  id: '1',
  revision: 1,
  tenantId: tenant,
  teamId,
  businessUnitId,
  ownerUserId,
  fields: {},
  createdAt: '',
  updatedAt: null,
  deletedAt: null,
});

describe('scope → Corteza filter', () => {
  it('tenant-wide, team, own and no grant', () => {
    expect(scopeQuery(access({ 'crm.lead.view': [[]] }), 'crm.lead.view')).toBe(
      `tenant_id = '${tenant}'`,
    );
    expect(
      scopeQuery(access({ 'crm.lead.view': [[{ scope: 'team', ids: [teamA] }]] }), 'crm.lead.view'),
    ).toBe(`tenant_id = '${tenant}' AND (((team_id = '${teamA}')))`);
    expect(scopeQuery(access({ 'crm.lead.view': [[{ scope: 'own' }]] }), 'crm.lead.view')).toBe(
      `tenant_id = '${tenant}' AND ((owner_user_id = '${user}'))`,
    );
    expect(scopeQuery(access({}), 'crm.lead.view')).toBeNull();
    expect(
      scopeQuery(access({ 'crm.lead.view': [[{ scope: 'team', ids: [] }]] }), 'crm.lead.view'),
    ).toBeNull();
  });

  it('only UUIDs reach the query text', () => {
    const injected = access({ 'crm.lead.view': [[{ scope: 'team', ids: ["x' OR '1'='1"] }]] });
    expect(() => scopeQuery(injected, 'crm.lead.view')).toThrow(/UUID/);
  });

  it('the same rules are re-checked on returned records', () => {
    const team = access({ 'crm.lead.view': [[{ scope: 'team', ids: [teamA] }]] });
    expect(inScope(team, 'crm.lead.view', record(teamA))).toBe(true);
    expect(inScope(team, 'crm.lead.view', record(teamB))).toBe(false);
    expect(inScope(team, 'crm.lead.view', { ...record(teamA), tenantId: randomUUID() })).toBe(
      false,
    );
    const own = access({ 'crm.lead.view': [[{ scope: 'own' }]] });
    expect(inScope(own, 'crm.lead.view', record(teamB, user))).toBe(true);
  });
});

describe('Corteza mapping', () => {
  const module: CortezaModule = {
    moduleID: '1',
    handle: 'lead',
    name: 'Lead',
    fields: [
      { name: 'title', kind: 'String' },
      { name: 'score', kind: 'Number' },
      { name: 'vip', kind: 'Bool' },
      { name: 'tags', kind: 'String', isMulti: true },
      { name: 'team_id', kind: 'String' },
      { name: 'tenant_id', kind: 'String' },
    ],
  };

  it('types values by field kind and keeps ownership out of business fields', () => {
    const mapped = fromCorteza(module, {
      recordID: '9',
      moduleID: '1',
      revision: 2,
      createdAt: '2026-11-27T08:00:00Z',
      values: [
        { name: 'title', value: 'شرکت آلفا' },
        { name: 'score', value: '42' },
        { name: 'vip', value: '1' },
        { name: 'tags', value: 'a' },
        { name: 'tags', value: 'b' },
        { name: 'team_id', value: teamA },
        { name: 'tenant_id', value: tenant },
      ],
    });
    expect(mapped).toMatchObject({
      id: '9',
      revision: 2,
      tenantId: tenant,
      teamId: teamA,
      fields: { title: 'شرکت آلفا', score: 42, vip: true, tags: ['a', 'b'] },
    });
    expect(mapped.fields).not.toHaveProperty('team_id');
  });

  it('refuses unknown and ownership fields on write', () => {
    expect(toCorteza(module, { title: 'x', vip: false, tags: ['a', 'b'] })).toEqual([
      { name: 'title', value: 'x' },
      { name: 'vip', value: '0' },
      { name: 'tags', value: 'a' },
      { name: 'tags', value: 'b' },
    ]);
    expect(() => toCorteza(module, { nope: 1 })).toThrow(/unknown/);
    expect(() => toCorteza(module, { team_id: teamB })).toThrow(/reserved/);
  });
});

describe('business unit scope', () => {
  it('a business-unit grant matches records of that unit only', () => {
    const unit = randomUUID();
    const marketing = access({ 'crm.lead.view': [[{ scope: 'business_unit', ids: [unit] }]] });
    expect(inScope(marketing, 'crm.lead.view', record(randomUUID(), randomUUID(), unit))).toBe(
      true,
    );
    expect(
      inScope(marketing, 'crm.lead.view', record(randomUUID(), randomUUID(), randomUUID())),
    ).toBe(false);
    expect(inScope(marketing, 'crm.lead.view', record(randomUUID()))).toBe(false);
  });
});

describe('search text (T-578)', () => {
  it('turns a ZWNJ into a LIKE wildcard and drops quotes and other symbols', () => {
    expect(searchText('نیک‌نام')).toBe('نیک%نام');
    expect(searchText('پارس‌‌داده')).toBe('پارس%داده');
    expect(searchText(" a'b%c_d;  ")).toBe('abcd');
    expect(searchText('sara@example.ir +98')).toBe('sara@example.ir +98');
    expect(searchText('‌')).toBe('%');
  });
});
