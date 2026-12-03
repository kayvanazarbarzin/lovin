import { expect, it } from 'vitest';
import { correlationId, observed } from './index.ts';

it('keeps valid correlation IDs and replaces arbitrary client text', () => {
  const id = correlationId();
  expect(correlationId(id)).toBe(id);
  expect(correlationId('invalid header')).toMatch(/^[a-f0-9-]{36}$/);
});

it('preserves failures when telemetry is disabled', async () => {
  const error = new Error('rollback');
  await expect(observed('db.transaction', undefined, () => Promise.reject(error))).rejects.toBe(
    error,
  );
});
