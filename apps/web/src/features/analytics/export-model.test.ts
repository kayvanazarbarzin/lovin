import { describe, expect, it } from 'vitest';
import {
  exportFilter,
  jobMessage,
  problemMessage,
  finished,
  type ExportJob,
} from './export-model.ts';

const job = (patch: Partial<ExportJob>): ExportJob => ({
  id: '00000000-0000-4000-8000-000000000001',
  report: 'leads',
  status: 'queued',
  error: null,
  row_count: null,
  truncated: false,
  created_at: '2027-01-05T08:00:00.000Z',
  expires_at: null,
  ...patch,
});

describe('export model', () => {
  it('sends the page filters with an exclusive end and the drilldown keys', () => {
    const filter = exportFilter(
      { from: '2026-12-21T20:30:00.000Z', to: '2027-01-19T20:30:00.000Z', channel: 'bale' },
      { status: 'new' },
    );
    expect(filter).toEqual({
      from: '2026-12-21T20:30:00.000Z',
      to: '2027-01-20T20:30:00.000Z',
      channel: 'bale',
      status: 'new',
    });
    expect(exportFilter({})).toEqual({});
  });

  it('polls until the worker settles the job', () => {
    expect(finished(job({ status: 'queued' }))).toBe(false);
    expect(finished(job({ status: 'running' }))).toBe(false);
    expect(finished(job({ status: 'done' }))).toBe(true);
    expect(finished(job({ status: 'failed' }))).toBe(true);
  });

  it('names each job state, with the row count when done', () => {
    expect(jobMessage(job({ status: 'running' }))).toEqual({ key: 'analytics.export.running' });
    expect(jobMessage(job({ status: 'done', row_count: 12 }))).toEqual({
      key: 'analytics.export.done',
      count: 12,
    });
    expect(jobMessage(job({ status: 'done', row_count: 100_000, truncated: true })).key).toBe(
      'analytics.export.truncated',
    );
    expect(jobMessage(job({ status: 'failed', error: 'EXPORT_FORBIDDEN' })).key).toBe(
      'analytics.export.forbidden',
    );
    expect(jobMessage(job({ status: 'failed', error: 'EXPORT_FAILED' })).key).toBe(
      'analytics.export.failed',
    );
  });

  it('maps a refused call to a line, never the API text', () => {
    expect(problemMessage({ status: 403, code: 'AUTHZ_DENIED' })).toBe(
      'analytics.export.forbidden',
    );
    expect(problemMessage({ status: 410, code: 'EXPORT_EXPIRED' })).toBe(
      'analytics.export.expired',
    );
    expect(problemMessage({ status: 500, code: 'ERROR' })).toBe('analytics.export.failed');
    expect(problemMessage({ status: 0, code: 'CONNECTION_LOST' })).toBe('common.connectionLost');
  });
});
