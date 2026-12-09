// Test stack of the content approval integration test (T-316): a migrated DB with the real matrix,
// Flowable 7.2 + Lavin's listener with BPM-CONTENT-01 deployed, a tenant with units A and B, a
// brand in A, the content board (owner team = brand team), people with matrix roles, the content,
// tasks, marketing and calendar APIs (content with the hook, the engine and marketing's campaign
// check) and an event pump running the projector, the starter and any extra consumers (T-324: the
// Bale sender). T-325: BPM-CAMPAIGN-01 is deployed too, with its starter, its card hook and the
// `marketing` board. T-319: the pump runs the brandguard (no AI gateway: tone = warn) unless the
// caller brings its own `content-brandguard` consumer. T-332: with `{ ai: true }` the real AI
// gateway on local Ollama serves the content routes (variants) and the brandguard tone check.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { campaignApproval, contentApproval, toBpmnXml } from '@lavin/bpmn';
import { createPerson, createTestIssuer, type TestPerson } from '@lavin/test-kit';
import type { EventHandler } from '@lavin/events';
import type pg from 'pg';
import { Network } from 'testcontainers';
import { buildApp } from '../app.ts';
import { createTokenVerifier } from '../auth.ts';
import { createAuditStore } from '../modules/audit/index.ts';
import { calendarRoutes } from '../modules/calendar/index.ts';
import { gatewayEmbedder } from '../modules/knowledge/index.ts';
import {
  brandguardOnReview,
  contentRoutes,
  REVIEW_CARD,
  reviewHook,
  startContentReview,
} from '../modules/content/index.ts';
import {
  CAMPAIGN_CARD,
  campaignHook,
  campaignVisible,
  marketingRoutes,
  startCampaignReview,
} from '../modules/marketing/index.ts';
import { taskProjector, tasksRoutes } from '../modules/tasks/index.ts';
import { startAiGateway } from './assist.ts';
import { startMigratedDatabase } from './database.ts';
import { eventPump, startEngine } from './slice.ts';

type Issuer = Awaited<ReturnType<typeof createTestIssuer>>;
type Engine = Awaited<ReturnType<typeof startEngine>>['flowable'];
type Ai = Awaited<ReturnType<typeof startAiGateway>> | null;
type Role =
  'managerA' | 'manager2A' | 'manager3A' | 'creatorA' | 'approverA' | 'agentA' | 'managerB';

const COLUMNS: [key: string, name: string, outcome: string | null, terminal: boolean][] = [
  ['awaiting', 'در انتظار', null, false],
  ['reviewed', 'بازبینی شد', 'reviewed', false],
  ['approved', 'تأیید شد', 'approved', false],
  ['changes', 'نیاز به اصلاح', 'changes_requested', false],
  ['resubmitted', 'ارسال دوباره', 'resubmitted', false],
  ['scheduled', 'زمان‌بندی شد', 'scheduled', false],
  ['rescheduled', 'جابه‌جا شد', 'rescheduled', false],
  ['reapproval', 'تأیید دوباره', 'reapproval', false],
  ['published', 'منتشر شد', 'published', true],
  ['exported', 'خروجی دستی', 'exported', true],
];

const CAMPAIGN_COLUMNS: typeof COLUMNS = [
  ['awaiting', 'در انتظار', null, false],
  ['reviewed', 'بازبینی شد', 'reviewed', false],
  ['approved', 'تأیید شد', 'approved', false],
  ['changes', 'نیاز به اصلاح', 'changes_requested', false],
  ['resubmitted', 'ارسال دوباره', 'resubmitted', false],
  ['started', 'شروع شد', 'started', false],
  ['rejected', 'رد شد', 'rejected', true],
  ['withdrawn', 'پس گرفته شد', 'withdrawn', true],
  ['completed', 'انجام شد', 'completed', true],
  ['cancelled', 'لغو شد', 'cancelled', true],
];

async function seedBoard(
  pool: pg.Pool,
  input: { tenant: string; team: string; key: string; columns: typeof COLUMNS },
) {
  const board = randomUUID();
  await pool.query(
    'INSERT INTO task.board (id, tenant_id, key, name, owner_team) VALUES ($1, $2, $3, $3, $4)',
    [board, input.tenant, input.key, input.team],
  );
  const columns: Record<string, string> = {};
  for (const [position, [key, name, outcome, terminal]] of input.columns.entries()) {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO task.board_column (board_id, key, name, position, bpm_outcome, is_terminal)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [board, key, name, position, outcome, terminal],
    );
    columns[key] = String(rows[0]?.id);
  }
  return { id: board, columns };
}

async function seedPeople(
  pool: pg.Pool,
  issuer: Issuer,
  org: { tenant: string; unitA: string; unitB: string; team: string },
) {
  const person = (role: string, unitId: string, teams: string[] = []) =>
    createPerson(pool, issuer, {
      tenantId: org.tenant,
      role,
      teams,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  const { unitA, unitB, team } = org;
  const people: Record<Role, TestPerson> = {
    managerA: await person('marketing_manager', unitA),
    manager2A: await person('marketing_manager', unitA),
    manager3A: await person('marketing_manager', unitA),
    // Writers sit in the content team, so they see the board (cards: only those assigned to them).
    creatorA: await person('content_creator', unitA, [team]),
    approverA: await person('brand_approver', unitA, [team]),
    agentA: await person('support_agent', unitA),
    managerB: await person('marketing_manager', unitB),
  };
  return people;
}

async function seed(pool: pg.Pool, issuer: Issuer, tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'rv', 'بازبینی')", [
    tenant,
  ]);
  const one = async (sql: string, values: unknown[]) =>
    String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);
  const unit = 'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id';
  const [unitA, unitB] = [await one(unit, [tenant, 'واحد الف']), await one(unit, [tenant, 'ب'])];
  const team = await one(
    "INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند') RETURNING id",
    [tenant, unitA],
  );
  const brand = await one(
    'INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
    [tenant, unitA, 'برند الف'],
  );
  const boards = { tenant, team };
  return {
    brand,
    team,
    units: { a: unitA, b: unitB },
    board: await seedBoard(pool, { ...boards, key: 'content', columns: COLUMNS }),
    campaignBoard: await seedBoard(pool, {
      ...boards,
      key: 'marketing',
      columns: CAMPAIGN_COLUMNS,
    }),
    people: await seedPeople(pool, issuer, { tenant, unitA, unitB, team }),
  };
}

/** The content, tasks (with both card hooks), marketing and calendar APIs. */
function stackApp(pool: pg.Pool, issuer: Issuer, engine: Engine, ai: Ai) {
  const audit = createAuditStore(pool);
  const copy = ai ? { gateway: ai.client, embed: gatewayEmbedder(ai.client) } : {};
  return buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [
      contentRoutes({ pool, audit, engine, campaigns: campaignVisible, ...copy }),
      tasksRoutes({
        pool,
        audit,
        engine,
        hooks: { [REVIEW_CARD]: reviewHook, [CAMPAIGN_CARD]: campaignHook },
      }),
      marketingRoutes({ pool, audit, webUrl: 'http://localhost:3000' }),
      calendarRoutes({ pool, audit }),
    ],
  });
}

/** The worker's consumers of the stack, then the caller's (which may replace the brandguard). */
function stackConsumers(engine: Engine, ai: Ai, consumers: [string, EventHandler][]) {
  const boards = { [contentApproval.key]: 'content', [campaignApproval.key]: 'marketing' };
  const own = consumers.some(([name]) => name === 'content-brandguard');
  const brandguard: [string, EventHandler][] = own
    ? []
    : [['content-brandguard', brandguardOnReview(ai?.client ?? null)]];
  return [
    ['task-projector', taskProjector(boards)],
    ['content-review-starter', startContentReview(engine)],
    ['campaign-review-starter', startCampaignReview(engine)],
    ...brandguard,
    ...consumers,
  ] as [string, EventHandler][];
}

export async function startReviewStack(
  consumers: [string, EventHandler][] = [],
  options: { ai?: boolean } = {},
) {
  const network = await new Network().start();
  const [started, bpm] = await Promise.all([startMigratedDatabase(8), startEngine(network)]);
  const pool = started.pool;
  const issuer = await createTestIssuer();
  const tenant = randomUUID();
  const seeded = await seed(pool, issuer, tenant);
  await bpm.flowable.deploy('content', await toBpmnXml(contentApproval));
  await bpm.flowable.deploy('campaign', await toBpmnXml(campaignApproval));
  const ai = options.ai ? await startAiGateway(pool, issuer, tenant) : null;
  const settle = eventPump(
    { lavin: pool, bpm },
    tenant,
    stackConsumers(bpm.flowable, ai, consumers),
  );
  const app = await stackApp(pool, issuer, bpm.flowable, ai);
  const stop = async () => {
    await Promise.all([app.close(), ai?.gateway.close()]);
    await Promise.all([pool.end(), bpm.data.end()]);
    await Promise.all([bpm.engine.stop(), started.database.container.stop()]);
    await bpm.database.stop();
    await network.stop();
  };
  const database = started.database.app;
  return { pool, app, bpm, settle, tenant, database, ...seeded, stop, gateway: ai?.client ?? null };
}
