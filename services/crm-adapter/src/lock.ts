// Per-record serialization for updates (docs/poc/corteza.md condition 2). Corteza replaces the
// whole value set and does not check `revision`, so the adapter compares revisions while holding
// a lock on the record: two concurrent updates with the same revision → one 412.
import type { Pool } from 'pg';

export type Locker = <T>(key: string, run: () => Promise<T>) => Promise<T>;

/** Raised when the caller's revision is not the record's current one (HTTP 412). */
export class CrmConflictError extends Error {
  constructor() {
    super('record revision changed');
    this.name = 'CrmConflictError';
  }
}

/** Serializes per key inside one process (single replica, tests). */
export function localLock(): Locker {
  const tails = new Map<string, Promise<unknown>>();
  return async (key, run) => {
    const current = (tails.get(key) ?? Promise.resolve()).then(run, run);
    const tail = current.catch(() => undefined);
    tails.set(key, tail);
    try {
      return await current;
    } finally {
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
}

/** Serializes per key across processes with a PostgreSQL session advisory lock. */
export function advisoryLock(pool: Pool): Locker {
  return async (key, run) => {
    const client = await pool.connect();
    let broken = false;
    try {
      await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [key]);
      try {
        return await run();
      } finally {
        await client
          .query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key])
          .catch(() => {
            broken = true; // dropping the connection releases the lock
          });
      }
    } finally {
      client.release(broken);
    }
  };
}
