// A migrated Lavin test database with the real permission matrix and the settings catalog, plus an
// app-role pool (shared by the board, inbox and CTI integration tests).
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseMatrix, seedMatrix } from '@lavin/authz';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { MIGRATIONS_DIR, startLavinDatabase, withClient } from '@lavin/test-kit';
import pg from 'pg';
import { migrate } from '../../../../tools/db-migrate/src/index.ts';

export async function startMigratedDatabase(maxConnections: number) {
  const database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  const pool = new pg.Pool({ ...database.app, max: maxConnections });
  await syncDefinitions(pool, CATALOG);
  return { database, pool };
}
