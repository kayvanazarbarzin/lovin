import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { applyFieldPolicy, type Access } from './index.ts';

function access(redactions: Access['redactions']): Access {
  return { tenantId: randomUUID(), userId: null, teamIds: [], grants: {}, redactions };
}

const contact = {
  id: 'c1',
  name: 'مریم نمونه',
  phone: '09121234567',
  pin: '1234',
  score: 98765432,
  national_id: '0012345678',
  address: { city: 'تهران' },
};

describe('applyFieldPolicy', () => {
  const restricted = access({
    'crm.contact': {
      phone: 'mask',
      pin: 'mask',
      score: 'mask',
      national_id: 'hide',
      address: 'mask',
    },
  });

  it('hides and masks fields the principal may not read', () => {
    expect(applyFieldPolicy(restricted, 'crm.contact', contact)).toEqual({
      id: 'c1',
      name: 'مریم نمونه',
      phone: '*******4567',
      pin: '****',
      score: '****5432',
      address: null,
    });
  });

  it('does not change the input record', () => {
    applyFieldPolicy(restricted, 'crm.contact', contact);
    expect(contact.phone).toBe('09121234567');
  });

  it('leaves other entities and principals without redactions untouched', () => {
    expect(applyFieldPolicy(restricted, 'crm.lead', contact)).toEqual(contact);
    expect(applyFieldPolicy(access({}), 'crm.contact', contact)).toEqual(contact);
  });

  it('keeps null values and missing fields as they are', () => {
    expect(applyFieldPolicy(restricted, 'crm.contact', { id: 'c2', phone: null })).toEqual({
      id: 'c2',
      phone: null,
    });
  });
});
