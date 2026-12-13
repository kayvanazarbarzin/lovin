// Queue observation (T-520) with several connections: one driver without queue status (a plugin
// that does not declare it, T-548) or one failing PBX must not stop the others being observed.
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { PbxCapabilityMissingError, type PbxDriver } from './driver.ts';
import { observeQueues } from './queues.ts';

const ROWS = [
  { connection_id: 'plugin', names: ['sales'] },
  { connection_id: 'broken', names: ['sales'] },
  { connection_id: 'ami', names: ['sales'] },
];

function fakePool() {
  const updates: unknown[][] = [];
  const pool = {
    query: async (sql: string, values: unknown[]) => {
      if (sql.includes('UPDATE')) updates.push(values);
      return { rows: sql.includes('array_agg') ? ROWS : [] };
    },
  };
  return { pool: pool as unknown as Pool, updates };
}

const driver = (getQueueStatus: PbxDriver['getQueueStatus']) =>
  ({ getQueueStatus }) as unknown as PbxDriver;

describe('observeQueues', () => {
  it('observes every connection, skips missing capability, then throws the first failure', async () => {
    const { pool, updates } = fakePool();
    const failure = new Error('PBX unreachable');
    const drivers = new Map([
      ['plugin', driver(() => Promise.reject(new PbxCapabilityMissingError('queue_status')))],
      ['broken', driver(() => Promise.reject(failure))],
      ['ami', driver(async () => [{ queue: 'sales', waiting: 2, members: [] }])],
    ]);
    await expect(observeQueues(pool, drivers)).rejects.toBe(failure);
    expect(updates).toEqual([['ami', 'sales', 2, '[]']]);
  });

  it('is quiet when the only failure is a missing capability', async () => {
    const { pool } = fakePool();
    const missing = driver(() => Promise.reject(new PbxCapabilityMissingError('queue_status')));
    const ok = driver(async () => []);
    const drivers = new Map([
      ['plugin', missing],
      ['broken', ok],
      ['ami', ok],
    ]);
    await expect(observeQueues(pool, drivers)).resolves.toBeUndefined();
  });
});
