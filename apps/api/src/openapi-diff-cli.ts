// CI step: pnpm --filter @lavin/api openapi:diff  (exit 1 when the API drifts from the contract)
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { emptyAccess } from '@lavin/authz';
import { parse } from 'yaml';
import pg from 'pg';
import { createAuditStore } from './modules/audit/index.ts';
import { buildApp } from './app.ts';
import { diffOpenApi, type Paths } from './openapi-diff.ts';

const CONTRACT = resolve(import.meta.dirname, '../../../docs/api/openapi.yaml');

const contract = parse(await readFile(CONTRACT, 'utf8')) as { paths: Paths };
const app = await buildApp({
  verifyToken: async () => ({ ok: false, reason: 'invalid' }),
  authorizer: { access: async (principal) => emptyAccess(principal.tenantId) },
  readiness: {},
  audit: createAuditStore(new pg.Pool()),
  issuer: 'https://sso.example.internal/realms/lavin',
});
await app.ready();
const generated = app.swagger() as unknown as { paths: Paths };
await app.close();

const report = diffOpenApi(contract.paths, generated.paths);
console.log(
  `OpenAPI diff: ${report.implemented} implemented of ${report.contracted} contract operations, ` +
    `${report.problems.length} problem(s)`,
);
for (const problem of report.problems) console.log(`  ✗ ${problem}`);
process.exitCode = report.problems.length > 0 ? 1 : 0;
