import { randomUUID } from 'node:crypto';
import type { Access } from '@lavin/authz';
import { recordIdOf, type CrmRecord } from '@lavin/crm-adapter';
import { describe, expect, it } from 'vitest';
import { createFields, patchFields, toLead } from './lead.ts';

const tenant = randomUUID();
const access = (redactions: Access['redactions'] = {}): Access => ({
  tenantId: tenant,
  userId: randomUUID(),
  teamIds: [],
  grants: {},
  redactions,
});
const record = (fields: Record<string, unknown>): CrmRecord => ({
  id: '524385297008230401',
  revision: 3,
  tenantId: tenant,
  teamId: randomUUID(),
  businessUnitId: null,
  ownerUserId: 'not-a-uuid',
  fields,
  createdAt: '2026-11-27T10:00:00Z',
  updatedAt: null,
  deletedAt: null,
});

describe('createFields', () => {
  it('normalizes Persian text, digits and email; sets the display title', () => {
    const fields = createFields({
      full_name: 'علي كريمي',
      phone: '۰۹۱۲-۱۲۳ ۴۵۶۷',
      email: ' Ali@Example.COM ',
      source: 'form',
      utm: { source: 'google' },
    });
    expect(fields).toMatchObject({
      full_name: 'علی کریمی',
      title: 'علی کریمی',
      phone: '+989121234567',
      email: 'ali@example.com',
      status: 'new',
      utm_source: 'google',
    });
    expect(createFields({ company_name: 'شرکت', source: 'api' })['title']).toBe('شرکت');
  });
});

describe('toLead', () => {
  it('maps fields with safe defaults and the reversible id', () => {
    const lead = toLead(access(), record({ status: 'weird', score: 140, utm_campaign: 'n' }));
    expect(lead).toMatchObject({ status: 'new', source: 'manual', score: 100, version: 3 });
    expect(lead.owner_id).toBeNull();
    expect(lead.utm).toEqual({ campaign: 'n' });
    expect(recordIdOf(tenant, 'lead', lead.id)).toBe('524385297008230401');
  });

  it('applies the crm.contact field policy', () => {
    const lead = toLead(
      access({ 'crm.contact': { phone: 'mask', email: 'hide' } }),
      record({ phone: '09121234567', email: 'a@b.c' }),
    );
    expect(lead.phone).toBe('*******4567');
    expect(lead).not.toHaveProperty('email');
  });
});

describe('patchFields', () => {
  it('keeps the title in step with the name and clears an override with null', () => {
    expect(patchFields({ full_name: 'زهرا', score_override: null })).toEqual({
      full_name: 'زهرا',
      title: 'زهرا',
      score_override: null,
    });
  });
});
