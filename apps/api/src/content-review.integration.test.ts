// @integration — T-316 content approval BPM-CONTENT-01 on real engines (migrated DB with the real
// matrix, Flowable 7.2 + listener): AT-16 — two versions, the approver asks for rework → nothing is
// published, the reason and every decision are kept, a rework task goes to the writer, who
// resubmits a newer version; AT-06 — a review card dropped on "published" is refused; the author
// cannot approve their own draft (409); an edit after approval sends the new version back to review
// and cancels the approved run; step permissions are enforced (403) and other units see nothing.
import { normalizePersian } from '@lavin/i18n';
import { disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startReviewStack } from './test-support/review.ts';

disableRyukOnWindows();
type Stack = Awaited<ReturnType<typeof startReviewStack>>;
let stack: Stack;
let people: Stack['people'];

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
  assignee_id: string | null;
  related?: { type: string; id: string };
}

const call = (
  who: TestPerson,
  request: { method: 'GET' | 'POST'; url: string; payload?: object; ifMatch?: string },
) =>
  stack.app.inject({
    method: request.method,
    url: `/api/v1${request.url}`,
    headers: { ...who.headers, ...(request.ifMatch ? { 'if-match': request.ifMatch } : {}) },
    ...(request.payload ? { payload: request.payload } : {}),
  });
const blocks = (text: string) => [{ type: 'paragraph', dir: 'rtl', text }];
async function createDraft(who: TestPerson, title: string) {
  const payload = { brand_id: stack.brand, format: 'caption', title, blocks: blocks(title) };
  const created = await call(who, { method: 'POST', url: '/drafts', payload });
  expect(created.statusCode).toBe(201);
  return String(created.json()['id']);
}
const save = (who: TestPerson, id: string, ifMatch: string, text: string) =>
  call(who, {
    method: 'POST',
    url: `/drafts/${id}/versions`,
    ifMatch,
    payload: { blocks: blocks(text) },
  });
const submit = (who: TestPerson, id: string, ifMatch: string) =>
  call(who, { method: 'POST', url: `/drafts/${id}/submit`, ifMatch });
const history = async (who: TestPerson, id: string) =>
  (await call(who, { method: 'GET', url: `/drafts/${id}/reviews` })).json() as {
    items: { status: string; version_number: number; steps: Record<string, unknown>[] }[];
  };

/** The draft's card with that title in the first column ("awaiting"), as `who` sees the board. */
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
async function instances(draftId: string) {
  const { rows } = await stack.pool.query<{ process_instance_id: string }>(
    'SELECT process_instance_id FROM cntn.review WHERE draft_id = $1 ORDER BY created_at',
    [draftId],
  );
  return rows.map((row) => row.process_instance_id);
}
const openTasks = async (instance: string | undefined) =>
  (await stack.bpm.flowable.tasks(instance ?? '')).map((task) => task.taskDefinitionKey);
const steps = (review: { steps: Record<string, unknown>[] } | undefined) =>
  review?.steps.map((step) => [step['step'], step['outcome'], step['reason']]);

describe('AT-16: a rejected draft keeps its versions, reason and history and is not published', () => {
  it('review → rework with reason → writer resubmits a newer version', async () => {
    const id = await createDraft(people.creatorA, 'کپشن یلدا');
    expect((await save(people.creatorA, id, '"1"', 'نسخه دوم')).statusCode).toBe(201);
    const submitted = await submit(people.creatorA, id, '"2"');
    expect(submitted.statusCode).toBe(202);
    expect(submitted.json()).toMatchObject({ status: 'in_review', version_number: 2 });
    expect((await submit(people.creatorA, id, '"2"')).json()).toMatchObject({
      code: 'REVIEW_OPEN',
    });
    await stack.settle();

    const review = await card(people.managerA, id, 'بازبینی محتوا');
    const skipped = await move(people.managerA, review, 'published');
    expect(skipped.statusCode).toBe(409); // AT-06: no path from review to published
    expect(skipped.json()).toMatchObject({ detail: 'outcome_not_allowed_by_process' });
    expect((await move(people.managerA, review, 'reviewed')).statusCode).toBe(200);
    await stack.settle();

    const approval = await card(people.approverA, id, 'تأیید برند و حقوقی');
    const silent = await move(people.approverA, approval, 'changes');
    expect(silent.statusCode).toBe(422);
    expect(silent.json()['errors']).toEqual([
      expect.objectContaining({ path: 'form_data.reason' }),
    ]);
    const reason = 'ادعای «۳۰٪ ارزان‌تر» منبع ندارد';
    expect((await move(people.approverA, approval, 'changes', { reason })).statusCode).toBe(200);
    await stack.settle();

    const [instance] = await instances(id);
    expect(await openTasks(instance)).toEqual(['revise']); // nothing scheduled or published
    const rework = await card(people.creatorA, id, 'اصلاح محتوا');
    expect(rework.assignee_id).toBe(people.creatorA.id);
    const [kept] = (await history(people.creatorA, id)).items;
    expect(kept).toMatchObject({ status: 'changes_requested', version_number: 2 });
    expect(steps(kept)).toEqual([
      ['submit', 'submitted', null],
      ['review', 'reviewed', null],
      // Stored Persian-normalized at the boundary (digits as Latin; the UI shows them in Persian).
      ['approve', 'changes_requested', normalizePersian(reason)],
    ]);
    const versions = await call(people.creatorA, { method: 'GET', url: `/drafts/${id}/versions` });
    expect(versions.json()['items']).toHaveLength(2);

    // Rework keeps the review: the writer saves v3 and resubmits it through the rework card.
    expect((await save(people.creatorA, id, '"2"', 'نسخه سوم با منبع')).statusCode).toBe(201);
    expect((await move(people.creatorA, rework, 'resubmitted')).statusCode).toBe(200);
    await stack.settle();
    expect(await openTasks(instance)).toEqual(['review']);
    const [again] = (await history(people.managerA, id)).items;
    expect(again).toMatchObject({ status: 'in_review', version_number: 3 });
    expect(steps(again)?.at(-1)).toEqual(['revise', 'resubmitted', null]);
    expect(await card(people.managerA, id, 'بازبینی محتوا')).toBeDefined();
  }, 300_000);
});

describe('T-316 approval rules', () => {
  it('the author cannot approve; an edit after approval goes back to review', async () => {
    const id = await createDraft(people.managerA, 'بنر کمپین زمستان');
    expect((await submit(people.approverA, id, '"1"')).statusCode).toBe(403); // no draft edit
    expect((await submit(people.managerB, id, '"1"')).statusCode).toBe(404); // other unit
    expect((await submit(people.managerA, id, '"1"')).statusCode).toBe(202);
    const reviews = (who: TestPerson) => call(who, { method: 'GET', url: `/drafts/${id}/reviews` });
    expect((await reviews(people.agentA)).statusCode).toBe(403); // no draft view
    expect((await reviews(people.managerB)).statusCode).toBe(404);
    await stack.settle();
    const review = await card(people.manager2A, id, 'بازبینی محتوا');
    expect((await move(people.manager2A, review, 'reviewed')).statusCode).toBe(200);
    await stack.settle();

    const approval = await card(people.managerA, id, 'تأیید برند و حقوقی');
    const own = await move(people.managerA, approval, 'approved');
    expect(own.statusCode).toBe(409);
    expect(own.json()).toMatchObject({ code: 'TRANSITION_REJECTED', detail: 'approver_is_author' });
    expect((await move(people.managerB, approval, 'approved')).statusCode).toBe(404);
    expect((await move(people.approverA, approval, 'approved')).statusCode).toBe(200);
    await stack.settle();

    const schedule = await card(people.approverA, id, 'زمان‌بندی انتشار');
    // A brand approver may approve but not schedule (no content.draft.publish).
    expect((await move(people.approverA, schedule, 'scheduled')).statusCode).toBe(403);

    expect((await save(people.managerA, id, '"1"', 'متن تازه پس از تأیید')).statusCode).toBe(201);
    // Superseded, its run not cancelled yet: the content hook refuses the stale card.
    const early = await move(people.manager2A, schedule, 'scheduled');
    expect(early.statusCode).toBe(409);
    expect(early.json()).toMatchObject({ detail: 'review_closed' });
    await stack.settle();
    const [frozen, fresh] = (await history(people.managerA, id)).items.reverse();
    expect(frozen).toMatchObject({ status: 'superseded', version_number: 1 });
    expect(steps(frozen)?.map((step) => step?.[0])).toEqual([
      'submit',
      'review',
      'approve',
      'supersede',
    ]);
    expect(fresh).toMatchObject({ status: 'in_review', version_number: 2 });
    const [approvedRun, newRun] = await instances(id);
    expect(await openTasks(approvedRun)).toEqual([]); // cancelled
    expect(await openTasks(newRun)).toEqual(['review']);
    // T-562: the cancelled run's open card is ended (off the board) and does not move.
    const version = schedule.version + 1;
    const ended = await call(people.manager2A, { method: 'GET', url: `/tasks/${schedule.id}` });
    expect(ended.json()).toMatchObject({ end_reason: 'cancelled', version });
    const stale = await move(people.manager2A, { ...schedule, version }, 'scheduled');
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ detail: 'task_ended' });
  }, 300_000);
});
