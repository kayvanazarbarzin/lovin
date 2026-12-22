import { LEAD_SOURCES as API_SOURCES, LEAD_STATUSES as API_STATUSES } from '@lavin/settings';
import { describe, expect, it } from 'vitest';
import { problemKey } from '../../lib/problems.ts';
import {
  differing,
  LEAD_PROBLEMS,
  LEAD_SOURCES,
  LEAD_STATUSES,
  leadInput,
  leadListHref,
  leadPatch,
  maskedName,
  readLeadSearch,
  readOverride,
  shownScore,
  validEntry,
  validName,
} from './lead-model.ts';

describe('lead page model (T-540)', () => {
  it('statuses and sources match the API', () => {
    expect([...LEAD_STATUSES]).toEqual([...API_STATUSES]);
    expect([...LEAD_SOURCES]).toEqual([...API_SOURCES]);
  });

  it('reads only known filters from the address and carries them to the next page', () => {
    const filter = readLeadSearch({ status: 'qualified', source: 'fax', mine: '1', q: ' علی ' });
    expect(filter).toMatchObject({ status: 'qualified', source: undefined, mine: true, q: 'علی' });
    expect(leadListHref(filter, 'c1')).toBe(
      `/crm/leads?cursor=c1&q=${encodeURIComponent('علی')}&mine=1&status=qualified`,
    );
  });

  it('a manual entry needs one contact field and leaves empty ones out', () => {
    const empty = {
      full_name: ' ',
      company_name: '',
      phone: '',
      email: '',
      source: 'manual',
      account_id: '',
    } as const;
    expect(leadInput(empty)).toBeNull();
    expect(leadInput({ ...empty, phone: '۰۹۱۲ ۱۲۳ ۴۵۶۷' })).toEqual({
      source: 'manual',
      phone: '۰۹۱۲ ۱۲۳ ۴۵۶۷',
    });
    expect(validEntry({ source: 'manual', phone: '0912' })).toBe(true);
    expect(validEntry({ source: 'website', phone: '0912' })).toBe(false);
    expect(validEntry({ source: 'manual', owner_id: 'x' })).toBe(false);
    // T-538: the account goes along when chosen; it must be an id.
    const account = '0b9d6c1e-4f6a-4a51-9d3c-2f1f5b8f7a10';
    expect(leadInput({ ...empty, email: 'a@b.ir', account_id: account })).toEqual({
      source: 'manual',
      email: 'a@b.ir',
      account_id: account,
    });
    expect(validEntry({ source: 'manual', phone: '0912', account_id: account })).toBe(true);
    expect(validEntry({ source: 'manual', phone: '0912', account_id: 'x' })).toBe(false);
  });

  it('the override wins; typed overrides accept Persian digits and empty clears', () => {
    expect(shownScore({ score: 40, score_override: 75 })).toBe(75);
    expect(shownScore({ score: 40, score_override: null })).toBe(40);
    expect(readOverride('۷۵')).toBe(75);
    expect(readOverride('')).toBeNull();
    expect(readOverride('101')).toBe('invalid');
    expect(readOverride('7.5')).toBe('invalid');
    expect(leadPatch({ kind: 'override', score: 75, reason: 'sales_review' })).toEqual({
      score_override: 75,
      score_override_reason: 'sales_review',
    });
    expect(leadPatch({ kind: 'owner', ownerId: 'u1' })).toEqual({ owner_id: 'u1' });
  });

  it('a merge offers only the fields where the duplicate differs', () => {
    expect(
      differing(
        { full_name: 'رضا', phone: '+989121234567' },
        { full_name: 'رضا', phone: '+989121234568', email: 'r@x.ir' },
      ),
    ).toEqual(['phone', 'email']);
  });
});

describe('T-584: a refused assignee', () => {
  it('shows its own message; other failures keep theirs', () => {
    expect(problemKey(LEAD_PROBLEMS, { status: 422, code: 'UNKNOWN_ASSIGNEE' })).toBe(
      'crm.lead.assign.refused',
    );
    expect(problemKey(LEAD_PROBLEMS, { status: 412, code: 'VERSION_CONFLICT' })).toBe(
      'crm.problem.stale',
    );
    expect(problemKey(LEAD_PROBLEMS, { status: 404, code: 'NOT_FOUND' })).toBe('common.notFound');
  });
});

describe('T-593: renaming a lead', () => {
  it('sends the trimmed name as full_name', () => {
    expect(leadPatch({ kind: 'name', fullName: '  سارا کریمی ' })).toEqual({
      full_name: 'سارا کریمی',
    });
  });

  it('takes 1–200 characters after trimming', () => {
    expect(validName('سارا')).toBe(true);
    expect(validName('   ')).toBe(false);
    expect(validName('ب'.repeat(200))).toBe(true);
    expect(validName('ب'.repeat(201))).toBe(false);
  });

  it('offers no edit for a name the field policy masked', () => {
    expect(maskedName({ full_name: '*****' })).toBe(true);
    expect(maskedName({ full_name: '******کریمی' })).toBe(true);
    expect(maskedName({ full_name: 'سارا کریمی' })).toBe(false);
    expect(maskedName({})).toBe(false);
  });
});

describe("T-596: one account's leads", () => {
  const account = '0b5c3a52-8f1e-4c1d-9a7e-2d4b6f8a1c3e';

  it('reads only a uuid as the account and keeps it on the next page', () => {
    expect(readLeadSearch({ account: 'north' }).accountId).toBe('');
    const filter = readLeadSearch({ account, status: 'new' });
    expect(filter.accountId).toBe(account);
    expect(leadListHref(filter, 'c2')).toBe(`/crm/leads?cursor=c2&status=new&account=${account}`);
  });

  it('clearing the account keeps the other filters', () => {
    const filter = readLeadSearch({ account, q: 'علی' });
    expect(leadListHref({ ...filter, accountId: '' })).toBe(
      `/crm/leads?q=${encodeURIComponent('علی')}`,
    );
  });
});
