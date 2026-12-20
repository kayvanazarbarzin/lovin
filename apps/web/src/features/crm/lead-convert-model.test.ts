import { describe, expect, it } from 'vitest';
import { problemKey } from '../../lib/problems.ts';
import {
  CONVERT_PROBLEMS,
  contactFromLead,
  convertEntry,
  contactName,
  NEW_CONTACT,
} from './lead-convert-model.ts';
import type { Lead } from './lead-model.ts';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const lead: Lead = {
  id: '22222222-2222-4222-8222-222222222222',
  full_name: ' سارا احمدی ',
  phone: '+989121234567',
  email: 'sara@example.ir',
  company_name: 'پارس داده',
  status: 'qualified',
  source: 'manual',
  score: 40,
  score_override: null,
  owner_id: null,
  account_id: ACCOUNT,
  duplicate_candidates: [],
  version: 3,
  created_at: '2026-12-20T08:00:00Z',
};

describe('lead to deal conversion (T-576)', () => {
  it('starts the deal from the company name and the lead account, with a new contact if allowed', () => {
    expect(convertEntry(lead, true)).toEqual({
      title: 'پارس داده',
      amount: '',
      contact_id: NEW_CONTACT,
      account_id: ACCOUNT,
      expected_close: '',
      forecast_category: '',
    });
    const person = convertEntry({ ...lead, company_name: '  ', account_id: null }, false);
    expect(person).toMatchObject({ title: 'سارا احمدی', contact_id: '', account_id: '' });
    expect(convertEntry({ ...lead, company_name: 'ب'.repeat(250) }, false).title).toHaveLength(200);
  });

  it('names the contact after the person, else the company', () => {
    const { full_name: _person, ...company } = lead;
    const { company_name: _company, ...person } = lead;
    expect(contactName(lead)).toBe('سارا احمدی');
    expect(contactName(company)).toBe('پارس داده');
    expect(contactName({ ...person, full_name: ' ' })).toBe('');
  });

  it('makes the contact from the lead fields the contact form accepts', () => {
    expect(contactFromLead(lead, ACCOUNT)).toEqual({
      name: 'سارا احمدی',
      phone: '+989121234567',
      email: 'sara@example.ir',
      account_id: ACCOUNT,
    });
    const rough = { ...lead, email: 'not-an-address', phone: '  ' };
    expect(contactFromLead(rough, 'not-a-uuid')).toEqual({ name: 'سارا احمدی' });
    expect(contactFromLead({ ...lead, full_name: '', company_name: '' })).toBeNull();
  });

  it('says why a conversion was refused, falling back to the common messages', () => {
    const key = (code: string, status = 422) => problemKey(CONVERT_PROBLEMS, { status, code });
    expect(key('LEAD_CONVERTED', 409)).toBe('crm.lead.convert.already');
    expect(key('UNKNOWN_LEAD')).toBe('crm.lead.convert.gone');
    expect(key('UNKNOWN_PIPELINE')).toBe('crm.deal.problem.pipeline');
    expect(key('UNKNOWN_CONTACT')).toBe('crm.deal.problem.contact');
    expect(key('AUTHZ_DENIED', 403)).toBe('common.forbidden');
    expect(key('ERROR', 500)).toBe('common.error');
  });
});
