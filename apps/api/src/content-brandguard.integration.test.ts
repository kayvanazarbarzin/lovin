// @integration — T-319 brandguard on real engines (migrated DB, Flowable 7.2 + BPM-CONTENT-01):
// a version that goes to review is checked once against the brand's approved Brand Core (worker
// consumer); a forbidden word fails the check with its reason and the approval card move is refused
// (409 brandguard_failed); a clean draft passes (tone judged by a stub model) and can be approved;
// an edit checks the new version once more; the model's `fail` is only a warn; a missing check
// blocks approval (pending); other units get 404.
import { randomUUID } from 'node:crypto';
import type { EventEnvelope, EventHandler } from '@lavin/events';
import { disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { transaction } from './db.ts';
import type { AiGateway } from './modules/ai/index.ts';
import { brandguardOnReview, REVIEW_CHANGED } from './modules/content/index.ts';
import { startReviewStack } from './test-support/review.ts';
import { startStubGateway } from './test-support/stub-gateway.ts';

disableRyukOnWindows();
type Stack = Awaited<ReturnType<typeof startReviewStack>>;
let stack: Stack;
let people: Stack['people'];
let model: Awaited<ReturnType<typeof startStubGateway>>;
const ai: { gateway: AiGateway | null } = { gateway: null };
const judge: EventHandler = (event, tx) => brandguardOnReview(ai.gateway)(event, tx);

const SECTIONS = {
  audience: 'مدیران فروش',
  value_proposition: 'CRM فارسی خودمیزبان',
  personality: 'صمیمی و دقیق',
  tone: 'رسمی و گرم',
  key_messages: ['لاوین CRM فارسی است.'],
  pillars: ['سادگی'],
  colours: [],
  logo_asset_id: null,
  words: { allowed: ['لاوین'], forbidden: ['ارزان'] },
  ctas: ['همین امروز دمو بگیرید'],
  legal_requirements: [],
  red_lines: [],
  sources: [],
};

beforeAll(async () => {
  stack = await startReviewStack([['content-brandguard', judge]]);
  people = stack.people;
  model = await startStubGateway(stack.pool, stack.tenant);
  ai.gateway = model.gateway;
  await stack.pool.query(
    `INSERT INTO cntn.brand_core_version (tenant_id, business_unit_id, brand_id, number, sections,
       status, created_by, approved_by, approved_at)
     VALUES ($1, $2, $3, 1, $4, 'approved', $5, $6, now())`,
    [stack.tenant, stack.units.a, stack.brand, SECTIONS, people.managerA.id, people.approverA.id],
  );
}, 900_000);

afterAll(async () => {
  model?.close();
  await stack?.stop();
}, 120_000);

interface Card {
  id: string;
  title: string;
  version: number;
  column_id: string;
  related?: { type: string; id: string };
}
interface Check {
  version_number: number;
  status: string;
  checks: { key: string; status: string; reasons: { code: string; detail?: string }[] }[];
  brand_core_version_id: string | null;
  rubric: Record<string, unknown> | null;
}

const call = (who: TestPerson, method: 'GET' | 'POST', url: string, payload?: object) =>
  stack.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: who.headers,
    ...(payload ? { payload } : {}),
  });
const blocks = (text: string) => [{ type: 'paragraph', dir: 'rtl', text }];

async function submitted(title: string, text: string) {
  const payload = { brand_id: stack.brand, format: 'caption', title, blocks: blocks(text) };
  const created = await call(people.creatorA, 'POST', '/drafts', payload);
  expect(created.statusCode).toBe(201);
  const id = String(created.json()['id']);
  const submit = await stack.app.inject({
    method: 'POST',
    url: `/api/v1/drafts/${id}/submit`,
    headers: { ...people.creatorA.headers, 'if-match': '"1"' },
  });
  expect(submit.statusCode).toBe(202);
  await stack.settle();
  return id;
}

const checks = async (who: TestPerson, id: string) =>
  (await call(who, 'GET', `/drafts/${id}/brandguard`)).json()['items'] as Check[];

async function card(draftId: string, title: string): Promise<Card> {
  const board = await call(people.managerA, 'GET', `/tasks/boards/${stack.board.id}`);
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
const move = (who: TestPerson, task: Card, column: string) =>
  call(who, 'POST', `/tasks/${task.id}/transition`, {
    target_column_id: stack.board.columns[column],
    expected_version: task.version,
  });

/** Review step passed by the second manager; returns the approval card. */
async function toApproval(id: string) {
  const review = await card(id, 'بازبینی محتوا');
  expect((await move(people.manager2A, review, 'reviewed')).statusCode).toBe(200);
  await stack.settle();
  return card(id, 'تأیید برند و حقوقی');
}

const byKey = (check: Check | undefined, key: string) =>
  check?.checks.find((item) => item.key === key);

describe('T-319 brandguard before approval', () => {
  it('a forbidden word fails the check with its reason and approval is refused', async () => {
    const id = await submitted('کپشن تخفیف', 'لاوین ارزان است. همین امروز دمو بگیرید.');
    const [check] = await checks(people.creatorA, id);
    expect(check).toMatchObject({ version_number: 1, status: 'fail' });
    expect(byKey(check, 'forbidden_words')).toEqual({
      key: 'forbidden_words',
      status: 'fail',
      reasons: [{ code: 'forbidden_word', detail: 'ارزان' }],
    });
    expect(byKey(check, 'tone')).toMatchObject({ status: 'warn' }); // empty model answer
    const approval = await toApproval(id);
    const refused = await move(people.approverA, approval, 'approved');
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({
      code: 'TRANSITION_REJECTED',
      detail: 'brandguard_failed',
    });
    expect((await call(people.managerB, 'GET', `/drafts/${id}/brandguard`)).statusCode).toBe(404);
    expect((await call(people.agentA, 'GET', `/drafts/${id}/brandguard`)).statusCode).toBe(403);
  }, 300_000);

  it('a clean draft passes and is approved; an edit is checked once more', async () => {
    model.replies.push('{"verdict":"pass","reasons":[]}');
    const id = await submitted('کپشن معرفی', 'لاوین CRM فارسی است. همین امروز دمو بگیرید.');
    const [check] = await checks(people.approverA, id);
    expect(check).toMatchObject({ version_number: 1, status: 'pass' });
    expect(check?.checks.every((item) => item.status === 'pass')).toBe(true);
    expect(check?.rubric).toMatchObject({
      prompt_key: 'content.brandguard.tone',
      model_version: 'stub-model',
    });
    expect(check?.brand_core_version_id).not.toBeNull();
    const approval = await toApproval(id);
    expect((await move(people.approverA, approval, 'approved')).statusCode).toBe(200);
    await stack.settle();

    // The same version again (redelivery or a second run) adds nothing.
    const again = {
      event_type: REVIEW_CHANGED,
      tenant_id: stack.tenant,
      correlation_id: randomUUID(),
      payload: { draft_id: id, version_number: 1, status: 'in_review' },
    } as unknown as EventEnvelope;
    await transaction(stack.pool, (tx) => judge(again, tx));
    expect(await checks(people.creatorA, id)).toHaveLength(1);

    // An edit after approval sends v2 to review: checked once; the model's fail is a warn.
    model.replies.push('{"verdict":"fail","reasons":["لحن بیش از حد رسمی است"]}');
    const saved = await stack.app.inject({
      method: 'POST',
      url: `/api/v1/drafts/${id}/versions`,
      headers: { ...people.creatorA.headers, 'if-match': '"1"' },
      payload: { blocks: blocks('لاوین CRM فارسی است. همین امروز دمو بگیرید!') },
    });
    expect(saved.statusCode).toBe(201);
    await stack.settle();
    const [second, first] = await checks(people.creatorA, id);
    expect(first).toMatchObject({ version_number: 1, status: 'pass' });
    expect(second).toMatchObject({ version_number: 2, status: 'warn' });
    expect(byKey(second, 'tone')).toEqual({
      key: 'tone',
      status: 'warn',
      reasons: [{ code: 'tone', detail: 'لحن بیش از حد رسمی است' }],
    });
  }, 300_000);

  it('approval waits for a check that has not run', async () => {
    model.replies.push('{"verdict":"pass","reasons":[]}');
    const id = await submitted('کپشن بهار', 'لاوین CRM فارسی است. همین امروز دمو بگیرید.');
    await stack.pool.query('DELETE FROM cntn.brandguard_check WHERE draft_id = $1', [id]);
    const approval = await toApproval(id);
    const refused = await move(people.approverA, approval, 'approved');
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ detail: 'brandguard_pending' });
  }, 300_000);
});
