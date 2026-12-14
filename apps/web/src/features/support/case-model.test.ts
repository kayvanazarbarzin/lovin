import { describe, expect, it } from 'vitest';
import { caseCursor, caseFilter, overdue, RESOLUTION_MAX, validResolution } from './case-model.ts';

describe('case model (T-550)', () => {
  it('takes only known statuses and base64url cursors from the address', () => {
    expect(caseFilter('closed')).toBe('closed');
    expect(caseFilter('awaiting_supervisor')).toBe('awaiting_supervisor');
    expect(caseFilter('drop table')).toBe('all');
    expect(caseFilter(undefined)).toBe('all');
    expect(caseCursor('MjAyNi0xMi0xNA_x-1')).toBe('MjAyNi0xMi0xNA_x-1');
    expect(caseCursor('a/b')).toBeNull();
    expect(caseCursor('x'.repeat(201))).toBeNull();
  });

  it('accepts a resolution of 1 to 2000 characters after trimming', () => {
    expect(validResolution('  پاسخ داده شد  ')).toBe('پاسخ داده شد');
    expect(validResolution('   ')).toBeNull();
    expect(validResolution('x'.repeat(RESOLUTION_MAX + 1))).toBeNull();
    expect(validResolution(42)).toBeNull();
  });

  it('marks an open case past its SLA due instant as overdue', () => {
    const now = new Date('2026-12-14T10:00:00Z');
    const due = { sla_due_at: '2026-12-14T09:00:00Z' };
    expect(overdue({ ...due, status: 'assigned' }, now)).toBe(true);
    expect(overdue({ ...due, status: 'closed' }, now)).toBe(false);
    expect(overdue({ sla_due_at: '2026-12-14T11:00:00Z', status: 'new' }, now)).toBe(false);
    expect(overdue({ sla_due_at: null, status: 'new' }, now)).toBe(false);
  });
});
