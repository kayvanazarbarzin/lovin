// Every route module of the API with stand-in engines (an unreachable Corteza, no BPM engine, no
// object store, no AI gateway). The contract check (`pnpm openapi:diff`) and the security sweep
// (T-417) mount exactly this list, so the sweep covers every contract operation; server.ts wires
// the same modules to the real engines.
import { CATALOG, type Kek } from '@lavin/settings';
import { cortezaClient, cortezaCrm } from '@lavin/crm-adapter';
import type pg from 'pg';
import type { createAuditStore } from './modules/audit/index.ts';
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
import { contextKeys, pluginRoutes } from './modules/plugins/index.ts';
import { localeRoutes, organizationRoutes } from './modules/orgs/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';
import { systemRoutes } from './modules/system/index.ts';
import { createTranslationCache, translationRoutes } from './modules/translations/index.ts';
import { crmRoutes } from './modules/crm/index.ts';
import {
  dealAmountLocked,
  dealLineRoutes,
  erpRoutes,
  erpWriteRoutes,
  quotaRoutes,
  salesRoutes,
} from './modules/sales/index.ts';
import { ctiRoutes } from './modules/cti/index.ts';
import { meetingRecordingRoutes, meetingRoutes } from './modules/meetings/index.ts';
import { notifyRoutes } from './modules/notify/index.ts';
import { supportRoutes } from './modules/support/index.ts';
import { tasksRoutes } from './modules/tasks/index.ts';
import { workflowRoutes } from './modules/workflows/index.ts';

export interface ContractDeps {
  pool: pg.Pool;
  audit: ReturnType<typeof createAuditStore>;
  kek: Kek;
  /**
   * Security sweep: the BPM engine, object store, directory and AI slots get a stand-in that fails
   * on use instead of null, so their routes get past "not configured" to their tenant checks (a
   * route that reaches the engine before rejecting a foreign id then answers 500).
   */
  unreachableEngines?: boolean;
}

// Every method rejects; `then` stays undefined so awaiting the object itself does not hang.
const failing = new Proxy(
  {},
  {
    get: (_, key) =>
      key === 'then' ? undefined : () => Promise.reject(new Error('stand-in engine used')),
  },
) as never;

const webUrl = 'http://localhost:3000';

export function contractModules({ pool, audit, kek, unreachableEngines }: ContractDeps) {
  const crm = cortezaCrm(cortezaClient({ baseUrl: 'http://127.0.0.1:9', token: () => '' }), {
    namespace: 'lavin_crm',
  });
  const engine = unreachableEngines ? failing : null;
  return [
    settingsRoutes({ pool, audit, kek, definitions: CATALOG }),
    translationRoutes({ pool, audit, cache: createTranslationCache(pool) }),
    iamRoutes({ pool, audit, directory: engine }),
    pluginRoutes({ pool, audit, directory: engine, ui: { keys: contextKeys(pool, kek), crm } }),
    localeRoutes({ pool, audit }),
    organizationRoutes({ pool, audit }),
    systemRoutes({ pool, audit, components: [], startedAt: new Date(), webUrl }),
    tasksRoutes({ pool, audit, engine: { complete: async () => undefined } }),
    workflowRoutes({ pool, audit, engine }),
    supportRoutes({ pool, audit }),
    ctiRoutes({ pool, audit, connections: { kek }, recordings: { kek, store: null } }),
    notifyRoutes({ pool, audit }),
    channelRoutes({ pool, audit, kek }),
    identityRoutes({ pool, audit }),
    inboxRoutes({ pool, audit }),
    broadcastRoutes({ pool, audit, segments: segmentContacts }),
    contentRoutes({ pool, audit, files: engine, engine }),
    marketingRoutes({ pool, audit, webUrl, connectors: { kek } }),
    analyticsRoutes({ pool, audit }),
    calendarRoutes({ pool, audit }),
    aiRoutes({ pool, audit, activationGate: promptActivationGate, startEvalRun: startRun }),
    knowledgeRoutes({ pool, audit, files: engine }),
    evalRoutes({ pool, audit, assist: engine }),
    crmRoutes({ pool, audit, crm, amountLocked: dealAmountLocked(pool) }),
    salesRoutes({ pool, audit, crm, kek }),
    dealLineRoutes({ pool, audit, crm }),
    erpWriteRoutes({ pool, audit, crm }),
    quotaRoutes({ pool, audit }),
    erpRoutes({ pool, audit, kek }),
    meetingRoutes({ pool, audit, crm, minter: { mint: async () => null } }),
    meetingRecordingRoutes({ pool, audit, kek, store: null }),
  ];
}
