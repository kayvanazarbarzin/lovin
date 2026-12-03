import type { Pool, PoolClient } from 'pg';
import { observed } from '@lavin/observability';

/** Runs `work` in one transaction; rolls back and rethrows on any error. */
export async function transaction<T>(pool: Pool, work: (tx: PoolClient) => Promise<T>) {
  return observed('db.transaction', undefined, () => runTransaction(pool, work));
}

async function runTransaction<T>(pool: Pool, work: (tx: PoolClient) => Promise<T>) {
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    const result = await work(tx);
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}
