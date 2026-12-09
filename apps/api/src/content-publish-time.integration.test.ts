// @integration — T-324c publish time per target (owner 2026-12-09) on the T-324 stack (Postgres,
// Flowable 7.2 + BPM-CONTENT-01, Bot API stand-in for Bale): one approved review goes out on one
// channel at the review's time and on another hours later; the publish step ends only after the
// last; a target's time may not come before the review's, changes need the publication's version
// and content.draft.publish on the draft, and a started publication keeps its time.
import type { TestPerson } from '@lavin/test-kit';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPublishStack, type Publication } from './test-support/publish.ts';

disableRyukOnWindows();
const HOUR = 3_600_000;
let t: Awaited<ReturnType<typeof startPublishStack>>;

beforeAll(async () => {
  t = await startPublishStack();
}, 900_000);

afterAll(async () => {
  await t?.stop();
}, 120_000);

describe('T-324c publish time per target', () => {
  it('posts each target at its own time and ends the publish step after the last', async () => {
    const { managerA, managerB, approverA } = t.stack.people;
    const id = await t.draft('دی لاوین', 'شب‌های بلند');
    const { rows } = await t.stack.pool.query<{ publish_at: Date }>(
      "SELECT publish_at FROM cntn.review WHERE draft_id = $1 AND status = 'scheduled'",
      [id],
    );
    const reviewAt = rows[0]?.publish_at.getTime() ?? 0;
    const at = (hours: number) => new Date(reviewAt + hours * HOUR).toISOString();
    const bale = { account_id: t.accounts.bale };
    const morning = await t.target(managerA, id, { ...bale, chat_id: '@lavin_morning' });
    expect(morning.json()).toMatchObject({ status: 'scheduled', publish_at: null });
    const early = { ...bale, chat_id: '@lavin_evening', publish_at: at(-1) };
    expect((await t.target(managerA, id, early)).json()).toMatchObject({
      code: 'PUBLISH_TIME_TOO_EARLY',
    });
    const created = await t.target(managerA, id, { ...early, publish_at: at(8) });
    expect(created.statusCode).toBe(201);
    const evening = created.json() as Publication;
    expect(evening.publish_at).toBe(at(8));

    const retime = (who: TestPerson, publishAt: string | null, version: number) =>
      t.call(who, {
        method: 'PATCH',
        url: `/publications/${evening.id}`,
        ifMatch: `"${version}"`,
        payload: { publish_at: publishAt },
      });
    expect((await retime(managerA, at(6), evening.version + 1)).statusCode).toBe(412);
    expect((await retime(approverA, at(6), evening.version)).statusCode).toBe(403);
    expect((await retime(managerB, at(6), evening.version)).statusCode).toBe(404);
    expect((await retime(managerA, at(-2), evening.version)).json()).toMatchObject({
      code: 'PUBLISH_TIME_TOO_EARLY',
    });
    const moved = await retime(managerA, at(6), evening.version);
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toMatchObject({ publish_at: at(6), version: evening.version + 1 });

    // The review's time: only the morning target goes out; the publish step waits for the evening.
    await t.timeHasCome(id);
    expect(await t.job()).toBe(true);
    await t.stack.settle();
    expect(await t.job()).toBe(true);
    expect(t.bale.postsTo('@lavin_morning')).toHaveLength(1);
    expect(t.bale.postsTo('@lavin_evening')).toHaveLength(0);
    const statuses = async () =>
      Object.fromEntries((await t.publications(id)).map((row) => [row.id, row]));
    const halfway = await statuses();
    expect(halfway[evening.id]?.status).toBe('scheduled');
    expect((await t.review(id))?.status).toBe('scheduled');

    // The evening time comes (fake clock): it goes out once; once started its time is fixed.
    await t.stack.pool.query(
      "UPDATE cntn.publication SET publish_at = now() - interval '1 minute' WHERE id = $1",
      [evening.id],
    );
    expect(await t.job()).toBe(true);
    const started = (await statuses())[evening.id];
    expect(started?.status).toBe('publishing');
    expect((await retime(managerA, null, started?.version ?? 0)).json()).toMatchObject({
      code: 'NOT_RESCHEDULABLE',
    });
    await t.stack.settle();
    expect(await t.job()).toBe(true);
    expect(t.bale.postsTo('@lavin_evening')).toHaveLength(1);
    expect((await t.review(id))?.status).toBe('published');
  }, 600_000);
});
