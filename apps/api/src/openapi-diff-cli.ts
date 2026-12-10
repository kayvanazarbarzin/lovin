// CI step: pnpm --filter @lavin/api openapi:diff  (exit 1 when the API drifts from the contract)
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { emptyAccess } from '@lavin/authz';
import { CATALOG, kekFromBytes } from '@lavin/settings';
import { parse } from 'yaml';
import pg from 'pg';
import { cortezaClient, cortezaCrm } from '@lavin/crm-adapter';
import { createAuditStore } from './modules/audit/index.ts';
import { aiRoutes } from './modules/ai/index.ts';
import { knowledgeRoutes } from './modules/knowledge/index.ts';
import { evalRoutes, promptActivationGate, startRun } from './modules/eval/index.ts';
import { broadcastRoutes } from './modules/broadcasts/index.ts';
import { calendarRoutes } from './modules/calendar/index.ts';
import { analyticsRoutes } from './modules/analytics/index.ts';
import { channelRoutes } from './modules/channels/index.ts';
import { contentRoutes } from './modules/content/index.ts';
import { marketingRoutes, segmentContacts } from './modules/marketing/index.ts';
import { identityRoutes, inboxRoutes } from './modules/inbox/index.ts';
import { iamRoutes } from './modules/iam/index.ts';
import { organizationRoutes } from './modules/orgs/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';
import { createTranslationCache, translationRoutes } from './modules/translations/index.ts';
import { crmRoutes } from './modules/crm/index.ts';
import { salesRoutes } from './modules/sales/index.ts';
import { ctiRoutes } from './modules/cti/index.ts';
import { meetingRoutes } from './modules/meetings/index.ts';
import { notifyRoutes } from './modules/notify/index.ts';
import { supportRoutes } from './modules/support/index.ts';
import { tasksRoutes } from './modules/tasks/index.ts';
import { workflowRoutes } from './modules/workflows/index.ts';
import { buildApp } from './app.ts';
import { diffOpenApi, type Paths } from './openapi-diff.ts';

const CONTRACT = resolve(import.meta.dirname, '../../../docs/api/openapi.yaml');

const contract = parse(await readFile(CONTRACT, 'utf8')) as { paths: Paths };
// Nothing is stored: the pool never connects and the throwaway KEK never encrypts.
const pool = new pg.Pool();
const audit = createAuditStore(pool);
const kek = kekFromBytes(randomBytes(32));
const crm = cortezaCrm(cortezaClient({ baseUrl: 'http://127.0.0.1:9', token: () => '' }), {
  namespace: 'lavin_crm',
});
const app = await buildApp({
  verifyToken: async () => ({ ok: false, reason: 'invalid' }),
  authorizer: { access: async (principal) => emptyAccess(principal.tenantId) },
  readiness: {},
  audit,
  modules: [
    settingsRoutes({ pool, audit, kek, definitions: CATALOG }),
    translationRoutes({ pool, audit, cache: createTranslationCache(pool) }),
    iamRoutes({ pool, audit, directory: null }),
    organizationRoutes({ pool, audit }),
    tasksRoutes({ pool, audit, engine: { complete: async () => undefined } }),
    workflowRoutes({ pool, audit, engine: null }),
    supportRoutes({ pool, audit }),
    ctiRoutes({ pool, audit, connections: { kek }, recordings: { kek, store: null } }),
    notifyRoutes({ pool, audit }),
    channelRoutes({ pool, audit, kek }),
    identityRoutes({ pool, audit }),
    inboxRoutes({ pool, audit }),
    broadcastRoutes({ pool, audit, segments: segmentContacts }),
    contentRoutes({ pool, audit }),
    marketingRoutes({ pool, audit, webUrl: 'http://localhost:3000' }),
    analyticsRoutes({ pool, audit }),
    calendarRoutes({ pool, audit }),
    aiRoutes({ pool, audit, activationGate: promptActivationGate, startEvalRun: startRun }),
    knowledgeRoutes({ pool, audit, files: null }),
    evalRoutes({ pool, audit }),
    crmRoutes({ pool, audit, crm }),
    salesRoutes({ pool, audit, crm, kek }),
    meetingRoutes({ pool, audit, crm, minter: { mint: async () => null } }),
  ],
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
