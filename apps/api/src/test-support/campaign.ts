// Helpers of the campaign approval integration test (T-325) on the publish stack (T-324): a
// workspace and campaigns of the unit-A marketing manager, touchpoints, card moves on the
// `marketing` board, a CRM contact with a Bale marketing consent and a Bale segment matching it,
// the campaign run with a fake clock and the engine's campaign start/finish jobs run as the worker
// does.
import type { TestPerson } from '@lavin/test-kit';
import { expect } from 'vitest';
import { recordConsent } from '../modules/consent/index.ts';
import { campaignStageHandlers, runDueTouchpoints } from '../modules/marketing/index.ts';
import type { Card, startPublishStack } from './publish.ts';

type Publish = Awaited<ReturnType<typeof startPublishStack>>;
const DAY = 86_400_000;
export const at = (offsetMs: number) => new Date(Date.now() + offsetMs);
export const inDays = (days: number) => at(days * DAY).toISOString();

/** A CRM contact of the brand team (unit A) with a Bale chat id and a granted marketing consent. */
async function seedBaleContact(t: Publish, chatId: string) {
  const { pool, tenant, team } = t.stack;
  const fields = { title: 'مشتری کمپین', email: 'c1@campaign.example' };
  await pool.query(
    `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, fields, changed_at)
     VALUES ($1, 'contact', '9001', 1, $2, $3, now())`,
    [tenant, team, fields],
  );
  const consent = { tenantId: tenant, purpose: 'marketing', channel: 'bale' } as const;
  await recordConsent(pool, {
    ...consent,
    crmContactId: '9001',
    address: chatId,
    granted: true,
    evidence: { form: 'campaign-test' },
  });
}

/** Workspace, campaign and touchpoint of the unit-A marketing manager. */
function planHelpers(t: Publish) {
  const managerA = t.stack.people.managerA;
  const post = async (who: TestPerson, url: string, payload: object) => {
    const reply = await t.call(who, { method: 'POST', url, payload });
    expect(reply.statusCode, reply.body).toBe(201);
    return reply.json<{ id: string; version: number }>();
  };
  const workspace = () =>
    post(managerA, '/marketing/workspaces', {
      business_unit_id: t.stack.units.a,
      name: 'بهار',
      starts_at: inDays(-1),
      ends_at: inDays(60),
    });
  /** A campaign ending in 30 days; by default it started a minute ago (its start timer fires). */
  const campaign = async (
    workspaceId: string,
    name: string,
    plan: { startsAt?: Date; teamId?: string } = {},
  ) =>
    post(managerA, '/campaigns', {
      workspace_id: workspaceId,
      name,
      starts_at: (plan.startsAt ?? at(-60_000)).toISOString(),
      ends_at: inDays(30),
      ...(plan.teamId ? { team_id: plan.teamId } : {}),
    });
  const touchpoint = (campaignId: string, payload: object) =>
    post(managerA, `/campaigns/${campaignId}/touchpoints`, payload);
  return { workspace, campaign, touchpoint };
}

export function campaignHelpers(t: Publish) {
  const { call } = t;
  const managerA = t.stack.people.managerA;
  const read = async (campaignId: string) =>
    (await call(managerA, { method: 'GET', url: `/campaigns/${campaignId}` })).json<{
      status: string;
      version: number;
      approved_by: string | null;
    }>();
  const submit = async (who: TestPerson, campaignId: string) => {
    const { version } = await read(campaignId);
    const url = `/campaigns/${campaignId}/submit`;
    return call(who, { method: 'POST', url, ifMatch: `"${version}"` });
  };
  const steps = async (campaignId: string) =>
    (await call(managerA, { method: 'GET', url: `/campaigns/${campaignId}/steps` })).json<{
      items: { step: string; outcome: string; reason: string | null; actor_id: string | null }[];
    }>().items;
  const touchpoints = async (campaignId: string) =>
    (await call(managerA, { method: 'GET', url: `/campaigns/${campaignId}/touchpoints` })).json<{
      items: { id: string; status: string; error: string | null; version: number }[];
    }>().items;
  return { ...planHelpers(t), read, submit, steps, touchpoints };
}

export function boardMoves(t: Publish) {
  const board = t.stack.campaignBoard;
  const cards = async (who: TestPerson) => {
    const reply = await t.call(who, { method: 'GET', url: `/tasks/boards/${board.id}` });
    const { columns } = reply.json() as { columns: { tasks: Card[] }[] };
    return columns.flatMap((column) => column.tasks);
  };
  /** The campaign's card with that title still awaiting a decision. */
  const openCard = async (who: TestPerson, campaignId: string, title: string) => {
    await t.stack.settle();
    const found = (await cards(who)).find(
      (task) =>
        task.related?.id === campaignId &&
        task.title === title &&
        task.column_id === board.columns['awaiting'],
    );
    if (!found) throw new Error(`no "${title}" card for ${campaignId}`);
    return found;
  };
  const move = (who: TestPerson, task: Card, column: string, formData?: object) =>
    t.call(who, {
      method: 'POST',
      url: `/tasks/${task.id}/transition`,
      payload: {
        target_column_id: board.columns[column],
        expected_version: task.version,
        ...(formData ? { form_data: formData } : {}),
      },
    });
  return { openCard, move };
}

export function runHelpers(t: Publish) {
  const { pool, tenant, bpm } = t.stack;
  /** One pass of the campaign run at `now` (fake clock). */
  const run = (now: Date) => runDueTouchpoints({ pool, tenantId: tenant, now: () => now });
  /** Runs the engine's `topic` jobs as the worker does, waiting up to ~40 s for the first. */
  const stageJobs = async (topic: 'campaign.start' | 'campaign.finish') => {
    const handlers = campaignStageHandlers({ db: pool, tenantId: tenant });
    for (let tries = 0; tries < 80; tries++) {
      const acquired = await bpm.jobs.acquire({ topic, workerId: 'test', count: 10 });
      for (const job of acquired)
        await bpm.jobs.complete(job.id, 'test', await handlers[topic](job));
      if (acquired.length) return acquired.length;
      await new Promise((done) => setTimeout(done, 500));
    }
    return 0;
  };
  const baleContact = (chatId: string) => seedBaleContact(t, chatId);
  return { run, stageJobs, baleContact };
}
