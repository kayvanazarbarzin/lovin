import { describe, expect, it } from 'vitest';
import {
  CANCEL_PROBLEMS,
  relatedLink,
  scheduledCallsPath,
  STATUS_KEYS,
  type ScheduledCall,
} from './scheduled-calls-model.ts';

const ID = '4a7f2c1e-9b3d-4e8f-a1c2-5d6e7f8a9b0c';
const call = (related_type: string | null, related_id: string | null): ScheduledCall => ({
  id: ID,
  number: '09121234567',
  status: 'requested',
  due_at: '2027-03-20T07:00:00Z',
  related_type,
  related_id,
});

describe('scheduled calls', () => {
  it('asks for all the caller’s calls, or those of one record', () => {
    expect(scheduledCallsPath()).toBe('/cti/calls/scheduled');
    expect(scheduledCallsPath({ type: 'case', id: ID })).toBe(
      `/cti/calls/scheduled?related_type=case&related_id=${ID}`,
    );
  });

  it('links a call to its contact or case page, and nothing else', () => {
    expect(relatedLink(call('contact', ID))).toEqual({
      href: `/crm/contacts/${ID}`,
      label: 'cti.scheduled.contact',
    });
    expect(relatedLink(call('case', ID))?.href).toBe(`/support/cases/${ID}`);
    expect(relatedLink(call('lead', ID))).toEqual({
      href: `/crm/leads/${ID}`,
      label: 'cti.scheduled.lead',
    });
    expect(relatedLink(call('deal', ID))).toEqual({
      href: `/crm/deals/${ID}`,
      label: 'cti.scheduled.deal',
    });
    expect(relatedLink(call('account', ID))).toBeNull();
    expect(relatedLink(call('constructor', ID))).toBeNull();
    expect(relatedLink(call('contact', '../../admin'))).toBeNull();
    expect(relatedLink(call(null, null))).toBeNull();
  });

  it('has a text for every status and for a refused cancel', () => {
    expect(Object.keys(STATUS_KEYS)).toHaveLength(6);
    expect(CANCEL_PROBLEMS['INVALID_TRANSITION']).toBe('cti.scheduled.problem.tooLate');
  });
});
