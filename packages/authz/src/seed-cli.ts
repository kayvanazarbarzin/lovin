// Usage (repo root): pnpm authz:seed [matrix.csv] — run after pnpm db:migrate; connects as
// lavin_migrator with values from .env. Safe to re-run (additive, see matrix.ts).
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { parseMatrix, seedMatrix } from './matrix.ts';

const password = process.env['LAVIN_DB_PASSWORD'];
if (!password) throw new Error('LAVIN_DB_PASSWORD is not set (see env.example)');
const file = process.argv[2] ?? 'docs/security/permission-matrix.csv';
const matrix = parseMatrix(await readFile(file, 'utf8'));

const client = new pg.Client({
  host: process.env['POSTGRES_HOST'] ?? '127.0.0.1',
  port: Number(process.env['POSTGRES_PORT'] ?? 5432),
  user: 'lavin_migrator',
  password,
  database: 'lavin',
});

await client.connect();
try {
  const result = await seedMatrix(client, matrix);
  console.log(
    `RBAC templates: ${matrix.permissions.length} permissions × ${matrix.roles.length} roles; ` +
      `inserted ${result.permissionsInserted} permissions, ${result.rolesInserted} roles, ` +
      `${result.grantsInserted} grants`,
  );
} finally {
  await client.end();
}
