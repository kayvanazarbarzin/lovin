import { describe, expect, it } from 'vitest';
import { initialForm, toInput, validInput, type CrmRecord } from './model.ts';

const ACCOUNT = '0b8f6c1e-4a52-4a7e-9a55-6f0e0c2d9b11';
const contact: CrmRecord = {
  id: '5d3c1e0a-1b2c-4d5e-8f90-a1b2c3d4e5f6',
  name: 'علی رضایی',
  phone: '+989121234567',
  team_id: null,
  owner_id: null,
  version: 3,
  created_at: '2026-12-11T08:00:00Z',
};

describe('CRM record forms', () => {
  it('a new record needs a name and sends trimmed, non-empty fields only', () => {
    expect(toInput('accounts', { name: '  ', industry: 'نرم‌افزار' })).toEqual({
      ok: false,
      problem: 'crm.problem.nameRequired',
    });
    expect(toInput('accounts', { name: ' شرکت لاوین ', industry: '' })).toEqual({
      ok: true,
      input: { name: 'شرکت لاوین' },
    });
  });

  it('an edit sends only changed values and refuses a form without changes', () => {
    const form = { ...initialForm('contacts', contact), email: 'a@example.com' };
    expect(toInput('contacts', form, contact)).toEqual({
      ok: true,
      input: { email: 'a@example.com' },
    });
    expect(toInput('contacts', initialForm('contacts', contact), contact)).toEqual({
      ok: false,
      problem: 'crm.problem.unchanged',
    });
  });

  it('T-536: refuses a country that is not two letters and a long address', () => {
    expect(toInput('accounts', { name: 'x', country: 'IRN' })).toMatchObject({
      problem: 'crm.problem.tooLong',
    });
    expect(toInput('accounts', { name: 'x', country: 'I1' })).toMatchObject({
      problem: 'crm.problem.country',
    });
    expect(toInput('accounts', { name: 'x', address_line: 'آ'.repeat(300) })).toMatchObject({
      ok: true,
    });
    expect(validInput('accounts', { postal_code: '۱۳۱۴۵-۶۷۸۹۰', tier: 'key' })).toBe(true);
  });

  it('refuses a bad email, a long text and an account that is not an id', () => {
    expect(toInput('contacts', { name: 'x', email: 'not-mail' })).toMatchObject({
      problem: 'crm.problem.email',
    });
    expect(toInput('accounts', { name: 'x'.repeat(201) })).toMatchObject({
      problem: 'crm.problem.tooLong',
    });
    expect(toInput('contacts', { name: 'x', account_id: 'abc' })).toMatchObject({
      problem: 'crm.problem.invalid',
    });
  });

  it('the server accepts only the kind fields with valid values', () => {
    expect(validInput('contacts', { name: 'x', account_id: ACCOUNT })).toBe(true);
    expect(validInput('accounts', { account_id: ACCOUNT })).toBe(false);
    expect(validInput('accounts', {})).toBe(false);
    expect(validInput('accounts', { name: ' x' })).toBe(false);
    expect(validInput('contacts', { name: 1 })).toBe(false);
  });

  it('a new contact starts with the account it was opened from', () => {
    expect(initialForm('contacts', undefined, ACCOUNT)).toMatchObject({ account_id: ACCOUNT });
    expect(initialForm('accounts', undefined, ACCOUNT)).toMatchObject({ name: '', country: 'IR' });
    expect(initialForm('accounts', undefined, ACCOUNT)).not.toHaveProperty('account_id');
  });

  it('T-581: an edit clears an emptied field with null but keeps the name and the country', () => {
    const linked: CrmRecord = { ...contact, email: 'a@example.com', account_id: ACCOUNT };
    const form = { ...initialForm('contacts', linked), phone: ' ', account_id: '' };
    expect(toInput('contacts', form, linked)).toEqual({
      ok: true,
      input: { phone: null, account_id: null },
    });
    const account: CrmRecord = { ...contact, name: 'شرکت', country: 'IR', province: 'tehran' };
    expect(toInput('accounts', { name: 'شرکت', country: 'IR', province: '' }, account)).toEqual({
      ok: true,
      input: { province: null },
    });
    expect(toInput('accounts', { name: 'شرکت', country: '' }, account)).toMatchObject({
      problem: 'crm.problem.country',
    });
    expect(validInput('contacts', { phone: null })).toBe(true);
    expect(validInput('contacts', { name: null })).toBe(false);
    expect(validInput('accounts', { country: null })).toBe(false);
  });
});
