// @integration — T-323 shared Jalali calendar on real engines (migrated DB with the real matrix,
// Flowable 7.2 + listener, BPM-CONTENT-01 deployed): GET /calendar/items merges touchpoints and
// dated content of the caller's scope only (other units, other times and callers with neither
// permission see nothing); scheduling and calendar moves of approved content are BPM transitions —
// outside the freeze window (48 h default) the publication waits again, inside it the draft goes
// back to brand/legal approval with the requested time, and a direct board move into the window is
// refused; batch production turns chosen ideas into drafts for one visible campaign.
import { disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startReviewStack } from './test-support/review.ts';

disableRyukOnWindows();
type Stack = Awaited<ReturnType<typeof startReviewStack>>;
let stack: Stack;
let people: Stack['people'];
const DAY = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();

beforeAll(async () => {
  stack = await startReviewStack();
  people = stack.people;
}, 900_000);

afterAll(async () => {
  await stack?.stop();
}, 120_000);

interface Card {
  id: string;
  title: string;
  version: number;
  column_id: string;
  related?: { type: string; id: string };
}
interface Item {
  kind: string;
  id: string;
  title: string;
  starts_at: string | null;
  status: string;
  version: number;
  editable: boolean;
  campaign: { id: string; name: string } | null;
  draft_id: string | null;
}
type Request = {
  method: 'GET' | 'POST';
  url: string;
  payload?: object;
  ifMatch?: string;
};

const call = (who: TestPerson, request: Request) =>
  stack.app.inject({
    method: request.method,
    url: `/api/v1${request.url}`,
    headers: { ...who.headers, ...(request.ifMatch ? { 'if-match': request.ifMatch } : {}) },
    ...(request.payload ? { payload: request.payload } : {}),
  });
const created = async (who: TestPerson, url: string, payload: object) => {
  const reply = await call(who, { method: 'POST', url, payload });
  expect(reply.statusCode).toBe(201);
  return String(reply.json()['id']);
};
const calendar = async (who: TestPerson, from = inDays(-1), to = inDays(30)) => {
  const query = new URLSearchParams({ from, to });
  return call(who, { method: 'GET', url: `/calendar/items?${query.toString()}` });
};
const itemsOf = async (who: TestPerson) =>
  (await calendar(who)).json() as { items: Item[]; unscheduled: Item[] };

const period = { starts_at: inDays(-10), ends_at: inDays(60) };
async function campaignIn(who: TestPerson, unit: string, name: string) {
  const workspace = { business_unit_id: unit, name: `فضای ${name}`, ...period };
  const workspaceId = await created(who, '/marketing/workspaces', workspace);
  return created(who, '/campaigns', { workspace_id: workspaceId, name, ...period });
}
const touchpoint = (who: TestPerson, campaignId: string, at: string) =>
  created(who, `/campaigns/${campaignId}/touchpoints`, { channel: 'bale', scheduled_at: at });

/** The draft's card with that title still awaiting a decision. */
async function card(who: TestPerson, draftId: string, title: string): Promise<Card> {
  const board = await call(who, { method: 'GET', url: `/tasks/boards/${stack.board.id}` });
  const tasks = (board.json() as { columns: { tasks: Card[] }[] }).columns.flatMap(
    (column) => column.tasks,
  );
  const found = tasks.find(
    (task) =>
      task.related?.id === draftId &&
      task.title === title &&
      task.column_id === stack.board.columns['awaiting'],
  );
  if (!found) throw new Error(`no "${title}" card for ${draftId}`);
  return found;
}
const move = (who: TestPerson, task: Card, column: string, formData?: object) =>
  call(who, {
    method: 'POST',
    url: `/tasks/${task.id}/transition`,
    payload: {
      target_column_id: stack.board.columns[column],
      expected_version: task.version,
      ...(formData ? { form_data: formData } : {}),
    },
  });
const schedule = (who: TestPerson, draftId: string, version: number, at: string) =>
  call(who, {
    method: 'POST',
    url: `/drafts/${draftId}/schedule`,
    ifMatch: `"${version}"`,
    payload: { publish_at: at },
  });
const openTasks = async (draftId: string) => {
  const { rows } = await stack.pool.query<{ process_instance_id: string }>(
    "SELECT process_instance_id FROM cntn.review WHERE draft_id = $1 AND status <> 'superseded'",
    [draftId],
  );
  const tasks = await stack.bpm.flowable.tasks(rows[0]?.process_instance_id ?? '');
  return tasks.map((task) => task.taskDefinitionKey);
};

/** A draft by the writer, reviewed and approved by others: its review waits for a schedule. */
async function approvedDraft(title: string) {
  const blocks = [{ type: 'paragraph', dir: 'rtl', text: title }];
  const payload = { brand_id: stack.brand, format: 'caption', title, blocks };
  const id = await created(people.creatorA, '/drafts', payload);
  const submit = { method: 'POST', url: `/drafts/${id}/submit`, ifMatch: '"1"' } as const;
  expect((await call(people.creatorA, submit)).statusCode).toBe(202);
  await stack.settle();
  const review = await card(people.managerA, id, 'بازبینی محتوا');
  expect((await move(people.managerA, review, 'reviewed')).statusCode).toBe(200);
  await stack.settle();
  const approval = await card(people.approverA, id, 'تأیید برند و حقوقی');
  expect((await move(people.approverA, approval, 'approved')).statusCode).toBe(200);
  await stack.settle();
  return id;
}
const contentItem = async (who: TestPerson, draftId: string) => {
  const { items, unscheduled } = await itemsOf(who);
  return [...items, ...unscheduled].find(
    (item) => item.draft_id === draftId && item.kind === 'content',
  );
};

/** Schedules or moves at the version the calendar shows, as the web calendar does. */
const reschedule = async (who: TestPerson, draftId: string, at: string) => {
  const item = await contentItem(people.managerA, draftId);
  return schedule(who, draftId, item?.version ?? 0, at);
};

describe('T-323 calendar items under the caller scope', () => {
  it('merges touchpoints and content of the own scope only', async () => {
    const campaignA = await campaignIn(people.managerA, stack.units.a, 'کمپین الف');
    const campaignB = await campaignIn(people.managerB, stack.units.b, 'کمپین ب');
    const near = await touchpoint(people.managerA, campaignA, inDays(3));
    const far = await touchpoint(people.managerA, campaignA, inDays(45));
    const other = await touchpoint(people.managerB, campaignB, inDays(3));
    const draftId = await approvedDraft('کپشن شب یلدا');
    expect(await contentItem(people.managerA, draftId)).toMatchObject({
      status: 'approved',
      starts_at: null,
      editable: true,
    });
    expect((await reschedule(people.managerA, draftId, inDays(10))).statusCode).toBe(200);

    const mine = await itemsOf(people.managerA);
    const ids = mine.items.map((item) => item.id);
    expect(ids).toContain(near);
    expect(ids).not.toContain(far); // outside [from, to)
    expect(ids).not.toContain(other); // another unit
    expect(mine.items.find((item) => item.id === near)).toMatchObject({
      kind: 'touchpoint',
      editable: true,
      campaign: { id: campaignA, name: 'کمپین الف' },
    });
    expect(await contentItem(people.managerA, draftId)).toMatchObject({ status: 'scheduled' });
    const theirs = await itemsOf(people.managerB);
    expect(theirs.items.map((item) => item.id)).toEqual([other]);
    expect(theirs.unscheduled).toEqual([]);
    // The brand approver sees the content (draft view) but may not move it (no publish).
    expect(await contentItem(people.approverA, draftId)).toMatchObject({ editable: false });
    expect((await calendar(people.agentA)).statusCode).toBe(403);
    expect((await calendar(people.managerA, inDays(0), inDays(63))).statusCode).toBe(422);
  }, 300_000);
});

describe('T-323 moving approved content goes through the BPM process', () => {
  it('moves outside the freeze window; inside it the draft goes back to approval', async () => {
    const id = await approvedDraft('پست تخفیف زمستان');
    const steps = async () => {
      const history = await call(people.managerA, { method: 'GET', url: `/drafts/${id}/reviews` });
      const [review] = history.json()['items'] as { steps: { step: string; outcome: string }[] }[];
      return review?.steps.map((step) => `${step.step}:${step.outcome}`);
    };
    expect((await schedule(people.managerA, id, 999, inDays(10))).statusCode).toBe(412);
    expect((await reschedule(people.approverA, id, inDays(10))).statusCode).toBe(403);
    const scheduled = await reschedule(people.managerA, id, inDays(10));
    expect(scheduled.json()).toMatchObject({ status: 'scheduled' });
    await stack.settle();

    const later = inDays(12);
    const moved = await reschedule(people.managerA, id, later);
    expect(moved.json()).toMatchObject({ status: 'scheduled', publish_at: later });
    await stack.settle();
    expect(await openTasks(id)).toEqual(['publish']);
    expect((await steps())?.slice(-2)).toEqual(['schedule:scheduled', 'publish:rescheduled']);

    // A board move into the freeze window is refused: it must go back to approval.
    const publish = await card(people.managerA, id, 'انتشار');
    const direct = await move(people.managerA, publish, 'rescheduled', { publish_at: inDays(1) });
    expect(direct.statusCode).toBe(409);
    expect(direct.json()).toMatchObject({ detail: 'reapproval_required' });

    const soon = inDays(1);
    const frozen = await reschedule(people.managerA, id, soon);
    expect(frozen.json()).toMatchObject({ status: 'in_approval', publish_at: soon });
    await stack.settle();
    expect(await openTasks(id)).toEqual(['approve']);
    expect(await contentItem(people.managerA, id)).toMatchObject({
      status: 'in_approval',
      starts_at: soon,
      editable: false,
    });
    expect((await reschedule(people.managerA, id, inDays(2))).json()).toMatchObject({
      code: 'NOT_SCHEDULABLE',
    });

    const again = await card(people.approverA, id, 'تأیید برند و حقوقی');
    expect((await move(people.approverA, again, 'approved')).statusCode).toBe(200);
    await stack.settle();
    expect(await contentItem(people.managerA, id)).toMatchObject({
      status: 'approved',
      starts_at: soon,
      editable: true,
    });
    expect((await reschedule(people.managerA, id, soon)).json()).toMatchObject({
      status: 'scheduled',
    });
    expect((await steps())?.slice(-3)).toEqual([
      'publish:reapproval',
      'approve:approved',
      'schedule:scheduled',
    ]);
  }, 600_000);
});

describe('T-323 batch production', () => {
  it('turns chosen ideas into drafts for one visible campaign', async () => {
    const campaign = await campaignIn(people.managerA, stack.units.a, 'کمپین بهار');
    const hidden = await campaignIn(people.managerB, stack.units.b, 'کمپین پنهان');
    const idea = (body: string) =>
      created(people.creatorA, '/ideas', { brand_id: stack.brand, body });
    const ideas = [await idea('ویدئوی کوتاه\nبا سه نکته'), await idea('ایمیل خوش‌آمد')];
    const batch = (who: TestPerson, campaignId: string) =>
      call(who, {
        method: 'POST',
        url: '/drafts/batch',
        payload: { campaign_id: campaignId, format: 'caption', idea_ids: ideas },
      });
    expect((await batch(people.managerA, hidden)).json()).toMatchObject({
      code: 'UNKNOWN_CAMPAIGN',
    });
    expect((await batch(people.managerB, hidden)).statusCode).toBe(404); // ideas of unit A
    const made = await batch(people.managerA, campaign);
    expect(made.statusCode).toBe(201);
    expect(made.json()['items']).toMatchObject([
      { title: 'ویدئوی کوتاه', campaign_id: campaign, idea_id: ideas[0], format: 'caption' },
      { title: 'ایمیل خوش‌آمد', campaign_id: campaign, idea_id: ideas[1] },
    ]);
  }, 120_000);
});
