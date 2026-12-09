// @integration — T-325 campaign approval and scheduled run (PRD MKT-005) on real engines (migrated
// DB with the real matrix, Flowable 7.2 + listener, BPM-CAMPAIGN-01 and BPM-CONTENT-01, a Bot API
// stand-in for Bale): a touchpoint of a campaign that is not approved never sends, whatever the
// clock says; the campaign owner cannot approve it and a brand approver outside its team cannot
// either; a rejection needs a reason and stays in the history. A campaign of the brand team, approved
// by that team's brand approver, starts on its timer, and at their time (fake clock) its touchpoints with approved content run exactly
// once — a Bale channel post through a content publication and a Bale broadcast to its segment —
// while one whose content is not approved waits; ending the running campaign completes it. In
// rework the run's period is fixed, everyone who changed the plan is refused as approver, other
// units see nothing, and a cancelled campaign never sends.
import { randomUUID } from 'node:crypto';
import { disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { broadcastFanout } from './modules/broadcasts/index.ts';
import { at, boardMoves, campaignHelpers, inDays, runHelpers } from './test-support/campaign.ts';
import { startPublishStack } from './test-support/publish.ts';

disableRyukOnWindows();
let t: Awaited<ReturnType<typeof startPublishStack>>;
let c: ReturnType<typeof campaignHelpers>;
let b: ReturnType<typeof boardMoves>;
let r: ReturnType<typeof runHelpers>;
let people: (typeof t)['stack']['people'];
let workspaceId: string;
let approvedDraft: string;
const CHANNEL = '@lavin_campaign';
const CUSTOMER = '5550001';
const DAY = 86_400_000;

beforeAll(async () => {
  t = await startPublishStack([['broadcast-fanout', broadcastFanout()]]);
  [c, b, r] = [campaignHelpers(t), boardMoves(t), runHelpers(t)];
  people = t.stack.people;
  workspaceId = (await c.workspace()).id;
  approvedDraft = await t.draft('جشنواره بهار', 'تا پایان فروردین');
  await r.baleContact(CUSTOMER);
}, 900_000);

afterAll(async () => {
  await t?.stop();
}, 120_000);

describe('T-325 unapproved campaigns never send', () => {
  it('refuses the owner as approver, needs approve rights and keeps the rejection reason', async () => {
    const { id } = await c.campaign(workspaceId, 'کمپین ردشده');
    const touchpoint = await c.touchpoint(id, {
      channel: 'bale',
      channel_account_id: t.accounts.bale,
      content_draft_id: approvedDraft,
      chat_id: CHANNEL,
      scheduled_at: inDays(1),
    });
    expect(await r.run(at(2 * DAY))).toBe(false); // draft
    const unseen = await t.call(people.managerA, {
      method: 'POST',
      url: `/campaigns/${id}/touchpoints`,
      payload: { channel: 'bale', content_draft_id: randomUUID() },
    });
    expect(unseen.json()).toMatchObject({ status: 422, code: 'UNKNOWN_CONTENT_DRAFT' });

    expect((await c.submit(people.managerA, id)).statusCode).toBe(202);
    expect((await c.submit(people.managerA, id)).json()).toMatchObject({
      code: 'CAMPAIGN_NOT_DRAFT',
    });
    const patch = await t.call(people.managerA, {
      method: 'PATCH',
      url: `/campaigns/${id}/touchpoints/${touchpoint.id}`,
      payload: { scheduled_at: inDays(2) },
      ifMatch: `"${touchpoint.version}"`,
    });
    expect(patch.json()).toMatchObject({ code: 'CAMPAIGN_LOCKED' });
    const review = await b.openCard(people.manager2A, id, 'بازبینی کمپین');
    expect((await b.move(people.manager2A, review, 'reviewed')).statusCode).toBe(200);
    expect(await r.run(at(2 * DAY))).toBe(false); // in approval

    const approve = await b.openCard(people.manager2A, id, 'تأیید برند و حقوقی کمپین');
    const own = await b.move(people.managerA, approve, 'approved');
    expect(own.statusCode).toBe(409);
    expect(own.json()).toMatchObject({ detail: 'approver_is_author' });
    // The brand approver may approve only campaigns of their team; this one has no team.
    expect((await b.move(people.approverA, approve, 'approved')).statusCode).toBe(403);
    expect((await b.move(people.manager2A, approve, 'rejected')).statusCode).toBe(422);
    const reason = 'بودجه با هدف نمی‌خواند';
    const rejected = await b.move(people.manager2A, approve, 'rejected', { reason });
    expect(rejected.statusCode).toBe(200);

    expect((await c.read(id)).status).toBe('rejected');
    expect(await c.steps(id)).toMatchObject([
      { step: 'submit', outcome: 'submitted', actor_id: people.managerA.id },
      { step: 'review', outcome: 'reviewed', actor_id: people.manager2A.id },
      { step: 'approve', outcome: 'rejected', reason, actor_id: people.manager2A.id },
    ]);
    expect(await r.run(at(2 * DAY))).toBe(false);
    expect((await c.touchpoints(id))[0]).toMatchObject({ status: 'planned' });
    expect(t.bale.postsTo(CHANNEL)).toHaveLength(0);
  }, 300_000);
});

describe('T-325 an approved campaign runs its touchpoints once at their time', () => {
  it('posts to the channel and broadcasts to the segment exactly once', async () => {
    const segment = await t.call(people.managerA, {
      method: 'POST',
      url: '/marketing/segments',
      payload: {
        business_unit_id: t.stack.units.a,
        name: 'مشتریان بله',
        channel: 'bale',
        definition: {
          match: 'all',
          rules: [{ kind: 'field', field: 'email', op: 'contains', value: '@campaign.example' }],
        },
      },
    });
    expect(segment.statusCode, segment.body).toBe(201);
    const segmentVersion = String(segment.json()['segment_version_id']);
    const pending = await t.call(people.creatorA, {
      method: 'POST',
      url: '/drafts',
      payload: {
        brand_id: t.stack.brand,
        format: 'caption',
        title: 'هنوز در کار',
        blocks: [{ type: 'paragraph', dir: 'rtl', text: 'پیش‌نویس' }],
      },
    });
    const { id } = await c.campaign(workspaceId, 'کمپین بهار', { teamId: t.stack.team });
    const common = {
      channel: 'bale',
      channel_account_id: t.accounts.bale,
      scheduled_at: inDays(1),
    };
    await c.touchpoint(id, { ...common, content_draft_id: approvedDraft, chat_id: CHANNEL });
    const blast = {
      ...common,
      content_draft_id: approvedDraft,
      segment_version_id: segmentVersion,
    };
    await c.touchpoint(id, blast);
    const waiting = { ...common, content_draft_id: String(pending.json()['id']), chat_id: CHANNEL };
    await c.touchpoint(id, waiting);

    expect((await c.submit(people.managerA, id)).statusCode).toBe(202);
    const review = await b.openCard(people.manager2A, id, 'بازبینی کمپین');
    expect((await b.move(people.manager2A, review, 'reviewed')).statusCode).toBe(200);
    const approve = await b.openCard(people.manager2A, id, 'تأیید برند و حقوقی کمپین');
    expect((await b.move(people.approverA, approve, 'approved')).statusCode).toBe(200);
    expect(await c.read(id)).toMatchObject({
      status: 'scheduled',
      approved_by: people.approverA.id,
    });

    // Not due yet; the start timer (a minute ago) starts the campaign through `campaign.start`.
    expect(await r.run(new Date())).toBe(false);
    expect(await r.stageJobs('campaign.start')).toBe(1);
    expect((await c.read(id)).status).toBe('running');

    const later = at(DAY + 60_000);
    expect(await r.run(later)).toBe(true);
    expect(await r.run(later)).toBe(true);
    expect(await r.run(later)).toBe(false); // the third waits for its content
    expect(await t.job()).toBe(true); // the publication goes out natively
    await t.stack.settle(); // broadcast fan-out and the Bale sender
    expect(await t.job()).toBe(true); // receipt
    expect(t.bale.postsTo(CHANNEL)).toHaveLength(1);
    expect(t.bale.postsTo(CUSTOMER)).toEqual([
      { chat_id: CUSTOMER, text: 'جشنواره بهار\n\n• یک\n• دو\n\nتا پایان فروردین' },
    ]);
    const [post, broadcast, wait] = await c.touchpoints(id);
    expect([post?.status, broadcast?.status, wait?.status]).toEqual(['done', 'done', 'planned']);

    // Later passes, redeliveries and receipts never send again.
    expect(await r.run(at(2 * DAY))).toBe(false);
    await t.stack.settle();
    expect(await t.job()).toBe(false);
    expect(t.bale.postsTo(CHANNEL)).toHaveLength(1);
    expect(t.bale.postsTo(CUSTOMER)).toHaveLength(1);
  }, 600_000);

  it('ends the running campaign through the finish task, which completes it', async () => {
    const campaigns = await t.call(people.managerA, { method: 'GET', url: '/campaigns' });
    const running = (campaigns.json()['items'] as { id: string; status: string }[]).find(
      (item) => item.status === 'running',
    );
    if (!running) throw new Error('no running campaign');
    const card = await b.openCard(people.manager2A, running.id, 'کمپین در حال اجرا');
    expect((await b.move(people.approverA, card, 'completed')).statusCode).toBe(403);
    expect((await b.move(people.manager2A, card, 'completed')).statusCode).toBe(200);
    expect(await r.stageJobs('campaign.finish')).toBe(1);
    expect((await c.read(running.id)).status).toBe('completed');
    expect((await c.steps(running.id)).map((step) => `${step.step}:${step.outcome}`)).toEqual([
      'submit:submitted',
      'review:reviewed',
      'approve:approved',
      'start:started',
      'running:completed',
      'finish:completed',
    ]);
  }, 300_000);
});

describe('T-325 rework, authors, other units and cancellation', () => {
  it('fixes the period in rework, refuses every author and never sends when cancelled', async () => {
    const { id } = await c.campaign(workspaceId, 'کمپین اصلاحی', { startsAt: at(DAY / 2) });
    const touchpoint = await c.touchpoint(id, {
      channel: 'bale',
      channel_account_id: t.accounts.bale,
      content_draft_id: approvedDraft,
      chat_id: CHANNEL,
      scheduled_at: inDays(1),
    });
    const steps = (who: TestPerson) =>
      t.call(who, { method: 'GET', url: `/campaigns/${id}/steps` });
    expect((await c.submit(people.managerB, id)).statusCode).toBe(404); // other unit
    expect((await c.submit(people.approverA, id)).statusCode).toBe(403); // no edit rights
    expect((await steps(people.managerB)).statusCode).toBe(404);
    expect((await steps(people.agentA)).statusCode).toBe(403);

    expect((await c.submit(people.managerA, id)).statusCode).toBe(202);
    const review = await b.openCard(people.manager2A, id, 'بازبینی کمپین');
    expect((await b.move(people.managerB, review, 'reviewed')).statusCode).toBe(404);
    const reason = 'زمان ارسال را دقیق کنید';
    expect((await b.move(people.manager2A, review, 'changes', { reason })).statusCode).toBe(200);

    // In rework the period (the run's timers) is fixed; the rest of the plan may change.
    const edit = async (payload: object) => {
      const { version } = await c.read(id);
      const url = `/campaigns/${id}`;
      return t.call(people.managerA, { method: 'PATCH', url, payload, ifMatch: `"${version}"` });
    };
    expect((await edit({ ends_at: inDays(40) })).json()).toMatchObject({
      code: 'REWORK_FIELD_LOCKED',
    });
    expect((await edit({ name: 'کمپین اصلاح‌شده' })).statusCode).toBe(200);
    const moved = await t.call(people.manager2A, {
      method: 'PATCH',
      url: `/campaigns/${id}/touchpoints/${touchpoint.id}`,
      payload: { scheduled_at: inDays(2) },
      ifMatch: `"${touchpoint.version}"`,
    });
    expect(moved.statusCode, moved.body).toBe(200);
    const revise = await b.openCard(people.managerA, id, 'اصلاح کمپین');
    expect((await b.move(people.managerA, revise, 'resubmitted')).statusCode).toBe(200);
    const again = await b.openCard(people.manager2A, id, 'بازبینی کمپین');
    expect((await b.move(people.manager2A, again, 'reviewed')).statusCode).toBe(200);

    // manager2A changed a touchpoint, so they are an author too.
    const approve = await b.openCard(people.manager3A, id, 'تأیید برند و حقوقی کمپین');
    expect((await b.move(people.manager2A, approve, 'approved')).json()).toMatchObject({
      detail: 'approver_is_author',
    });
    expect((await b.move(people.manager3A, approve, 'approved')).statusCode).toBe(200);
    expect(await c.read(id)).toMatchObject({
      status: 'scheduled',
      approved_by: people.manager3A.id,
    });

    // Cancelled before its start: the touchpoint never runs, even when due.
    const waiting = await b.openCard(people.manager2A, id, 'در انتظار شروع کمپین');
    expect((await b.move(people.manager2A, waiting, 'cancelled')).statusCode).toBe(422);
    const cancel = await b.move(people.manager2A, waiting, 'cancelled', { reason: 'بودجه قطع شد' });
    expect(cancel.statusCode).toBe(200);
    expect((await c.read(id)).status).toBe('cancelled');
    const posts = t.bale.postsTo(CHANNEL).length;
    expect(await r.run(at(3 * DAY))).toBe(false);
    expect((await c.touchpoints(id))[0]).toMatchObject({ status: 'planned' });
    expect(t.bale.postsTo(CHANNEL)).toHaveLength(posts);
    expect((await c.steps(id)).map((step) => `${step.step}:${step.outcome}`)).toEqual([
      'submit:submitted',
      'review:changes_requested',
      'revise:resubmitted',
      'review:reviewed',
      'approve:approved',
      'scheduled:cancelled',
    ]);
  }, 300_000);
});
