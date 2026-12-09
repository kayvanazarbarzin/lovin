// @integration — T-324 publish to Bale/Rubika or manual handoff (PRD MKT-007/CNT-014, AT-04, AT-13,
// E2E-03 steps 4–5) on real engines (migrated DB with the real matrix, Flowable 7.2 + listener,
// BPM-CONTENT-01) with a Bot API stand-in for Bale: at the publication time (fake clock: the
// review's time is moved into the past) a Bale channel with a verified `channel_post` gets a native
// post through the channel gateway and the provider's receipt is stored; a Rubika channel without
// it gets an export bundle and a "manual publish" card and stays `awaiting_manual` until a person
// gives evidence; a sender killed mid-post never posts twice (its send ends `stuck` → failed, and
// evidence settles it); the publish card cannot be dragged to success before; users without
// content.draft.publish get 403.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { markStuckSends, type BotSend } from '@lavin/channel-gateway';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPublishStack } from './test-support/publish.ts';

disableRyukOnWindows();
let t: Awaited<ReturnType<typeof startPublishStack>>;
let people: (typeof t)['stack']['people'];

beforeAll(async () => {
  t = await startPublishStack();
  people = t.stack.people;
}, 900_000);

afterAll(async () => {
  await t?.stop();
}, 120_000);

describe('T-324 Bale channel with a verified channel_post: native post with a real receipt', () => {
  it('posts once at the publication time, stores the receipt and ends the publish step', async () => {
    const id = await t.draft('یلدای لاوین', 'شب یلدا مبارک');
    const body = { account_id: t.accounts.bale, chat_id: '@lavin_news' };
    const created = await t.target(people.managerA, id, body);
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ status: 'scheduled', provider: 'bale', method: null });
    expect((await t.target(people.managerA, id, body)).json()).toMatchObject({
      code: 'DUPLICATE_PUBLICATION',
    });

    // Nothing is due yet, and the publish card cannot be dragged to success without a receipt.
    expect(await t.job()).toBe(false);
    const early = await t.move(
      people.managerA,
      await t.openCard(people.managerA, id, 'انتشار'),
      'published',
    );
    expect(early.statusCode).toBe(409);
    expect(early.json()).toMatchObject({ detail: 'publication_pending' });

    await t.timeHasCome(id);
    expect(await t.job()).toBe(true);
    expect((await t.publications(id))[0]).toMatchObject({ status: 'publishing', method: 'native' });
    await t.stack.settle(); // the worker's Bale sender
    expect(t.bale.postsTo('@lavin_news')).toEqual([
      { chat_id: '@lavin_news', text: 'یلدای لاوین\n\n• یک\n• دو\n\nشب یلدا مبارک' },
    ]);
    expect(await t.job()).toBe(true);
    const [published] = await t.publications(id);
    expect(published).toMatchObject({ status: 'published', method: 'native', evidence: null });
    expect(published?.provider_ref).toMatch(/^70\d\d$/);
    const ended = await t.review(id);
    expect(ended?.status).toBe('published');
    expect(ended?.steps.at(-1)).toMatchObject({
      step: 'publish',
      outcome: 'published',
      actor_id: people.managerA.id,
    });

    // Redeliveries and later passes never post again.
    await t.stack.settle();
    expect(await t.job()).toBe(false);
    expect(t.bale.postsTo('@lavin_news')).toHaveLength(1);
  }, 600_000);
});

describe('T-324 Rubika without channel_post: manual handoff with evidence', () => {
  it('opens a manual publish card with the bundle and waits for evidence', async () => {
    const id = await t.draft('بهار لاوین', 'تخفیف بهاری');
    const body = { account_id: t.accounts.rubika, chat_id: '@lavin_rubika' };
    expect((await t.target(people.managerA, id, body)).statusCode).toBe(201);
    await t.timeHasCome(id);
    expect(await t.job()).toBe(true);
    const [waiting] = await t.publications(id);
    expect(waiting).toMatchObject({
      status: 'awaiting_manual',
      method: 'manual',
      bundle: { text: 'بهار لاوین\n\n• یک\n• دو\n\nتخفیف بهاری', files: [] },
      error: 'UNSUPPORTED_CAPABILITY: channel_post',
    });
    const manual = (await t.cards(people.managerA)).find((task) => task.id === waiting?.task_id);
    expect(manual).toMatchObject({
      title: 'انتشار دستی: بهار لاوین در @lavin_rubika',
      related: { type: 'content_publication', id: waiting?.id },
    });
    const sends = await t.stack.pool.query(
      "SELECT 1 FROM evnt.outbox WHERE aggregate_id = $1 AND event_type = 'message.send.requested.v1'",
      [waiting?.id],
    );
    expect(sends.rowCount).toBe(0);

    // It stays awaiting until evidence; the publish card cannot end before.
    expect(await t.job()).toBe(false);
    expect((await t.publications(id))[0]?.status).toBe('awaiting_manual');
    const publish = await t.openCard(people.managerA, id, 'انتشار');
    expect((await t.move(people.managerA, publish, 'exported')).json()).toMatchObject({
      detail: 'publication_pending',
    });

    const pub = waiting?.id ?? '';
    const link = { url: 'https://rubika.ir/lavin/1' };
    expect((await t.evidence(people.approverA, pub, link)).statusCode).toBe(403);
    expect((await t.evidence(people.managerB, pub, link)).statusCode).toBe(404);
    expect((await t.evidence(people.managerA, pub, { url: 'http://rubika.ir/1' })).statusCode).toBe(
      400,
    );
    expect((await t.evidence(people.managerA, pub, {})).statusCode).toBe(400);
    expect(
      (await t.evidence(people.managerA, pub, { attachment_id: randomUUID() })).json(),
    ).toMatchObject({
      code: 'UNKNOWN_ATTACHMENT',
    });
    const given = await t.evidence(people.managerA, pub, link);
    expect(given.statusCode).toBe(200);
    expect(given.json()).toMatchObject({
      status: 'published',
      method: 'manual',
      evidence: { url: link.url, by: people.managerA.id },
    });
    expect((await t.evidence(people.managerA, pub, link)).json()).toMatchObject({
      code: 'NOT_AWAITING_EVIDENCE',
    });
    const closed = (await t.cards(people.managerA)).find((task) => task.id === waiting?.task_id);
    expect(closed?.column_id).toBe(t.stack.board.columns['published']);
    expect((await t.review(id))?.status).toBe('exported');
  }, 600_000);
});

describe('T-324 AT-13: the sender is killed while posting', () => {
  it('restart → no second post; the stuck send fails visibly and evidence settles it', async () => {
    const id = await t.draft('نوروز لاوین', 'نوروز پیروز');
    await t.target(people.managerA, id, { account_id: t.accounts.bale, chat_id: '@lavin_crash' });
    await t.timeHasCome(id);
    expect(await t.job()).toBe(true);
    const [publishing] = await t.publications(id);
    const { rows } = await t.stack.pool.query<{ payload: BotSend }>(
      "SELECT payload FROM evnt.outbox WHERE aggregate_id = $1 AND event_type = 'message.send.requested.v1'",
      [publishing?.id],
    );
    expect(rows).toHaveLength(1);

    t.bale.state.holding = true;
    const script = fileURLToPath(new URL('./test-support/publish-child.ts', import.meta.url));
    const input = JSON.stringify({ ...t.child, request: rows[0]?.payload });
    const child = spawn(process.execPath, [script], {
      env: { ...process.env, PUBLISH_CHILD: input },
      stdio: 'ignore',
    });
    const end = Date.now() + 60_000;
    while (t.bale.postsTo('@lavin_crash').length === 0 && Date.now() < end)
      await new Promise((done) => setTimeout(done, 50));
    child.kill('SIGKILL');
    await new Promise((done) => child.once('exit', done));
    t.bale.state.holding = false;

    // The restarted worker gets the same request again (pump redelivery) and runs the job again.
    await t.stack.settle();
    expect(await t.job()).toBe(false);
    expect(t.bale.postsTo('@lavin_crash')).toHaveLength(1);
    expect((await t.publications(id))[0]?.status).toBe('publishing');

    expect(await markStuckSends(t.stack.pool, 0)).toBeGreaterThanOrEqual(1);
    expect(await t.job()).toBe(true);
    const [failed] = await t.publications(id);
    expect(failed).toMatchObject({ status: 'failed', method: 'native' });
    expect(failed?.error).toMatch(/^stuck: /);
    expect(t.bale.postsTo('@lavin_crash')).toHaveLength(1);

    // A person checked the channel: the evidence settles it as a manual publication.
    const link = { url: 'https://ble.ir/lavin_crash/9' };
    const given = await t.evidence(people.managerA, failed?.id ?? '', link);
    expect(given.json()).toMatchObject({ status: 'published', method: 'manual' });
    expect((await t.review(id))?.status).toBe('exported');
  }, 600_000);
});

describe('T-324 publication targets need content.draft.publish', () => {
  it('refuses users without it and checks account, render and chat id', async () => {
    const id = await t.draft('پاییز لاوین', 'پاییز');
    const body = { account_id: t.accounts.bale, chat_id: '@lavin_autumn' };
    const { managerA } = people;
    expect((await t.target(people.approverA, id, body)).statusCode).toBe(403);
    expect((await t.target(people.agentA, id, body)).statusCode).toBe(403);
    expect((await t.target(people.managerB, id, body)).statusCode).toBe(404); // another unit
    const unknownAccount = await t.target(managerA, id, { ...body, account_id: randomUUID() });
    expect(unknownAccount.json()).toMatchObject({ code: 'UNKNOWN_ACCOUNT' });
    const unknownRender = await t.target(managerA, id, { ...body, render_id: randomUUID() });
    expect(unknownRender.json()).toMatchObject({ code: 'UNKNOWN_RENDER' });
    expect((await t.target(managerA, id, { ...body, chat_id: 'bad id!' })).statusCode).toBe(400);
    const list = { method: 'GET', url: `/drafts/${id}/publications` } as const;
    expect((await t.call(people.agentA, list)).statusCode).toBe(403);
  }, 300_000);
});
