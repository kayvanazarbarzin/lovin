// @integration — T-315 content drafts on a migrated DB with the real permission matrix: three
// versions, a diff v1↔v3 and a rollback; a mention writes one notification request that the
// notifier turns into one in-app notification; own-scope writers cannot save someone else's draft
// (404); other units see nothing (404 + audit); an image asset with an expired licence is refused.
import { randomUUID } from 'node:crypto';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { notificationFanout } from './modules/notify/index.ts';
import { startDraftStack } from './test-support/drafts.ts';

disableRyukOnWindows();
type Stack = Awaited<ReturnType<typeof startDraftStack>>;
let stack: Stack;
let pool: Stack['pool'];
let ids: Stack['ids'];
let people: Stack['people'];

beforeAll(async () => {
  stack = await startDraftStack();
  ({ pool, ids, people } = stack);
}, 300_000);

afterAll(async () => {
  await stack?.stop();
});

const deniedAudits = async (action: string, actorId: string) =>
  (
    await pool.query(
      `SELECT 1 FROM logs.audit_event WHERE action = $1 AND outcome = 'denied' AND actor_id = $2`,
      [action, actorId],
    )
  ).rows.length;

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
const paragraph = (text: string, dir = 'auto') => ({ type: 'paragraph', dir, text });
const save = (who: TestPerson, id: string, version: string, blocks: object[]) =>
  call(who, {
    method: 'POST',
    url: `/drafts/${id}/versions`,
    ifMatch: version,
    payload: { blocks },
  });

describe('T-315 drafts', () => {
  let draft = '';

  it('saves three versions, diffs v1↔v3 and rolls back to v1 as v4', async () => {
    const created = await call(people.creatorA, {
      method: 'POST',
      url: '/drafts',
      payload: {
        brand_id: ids.brandA,
        format: 'caption',
        title: 'کپشن نوروز',
        blocks: [{ type: 'heading', text: 'نوروز ۱۴۰۵' }, paragraph('۵ نکته برای Lavin CRM')],
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.headers['etag']).toBe('"1"');
    draft = String(created.json()['id']);
    expect(created.json()).toMatchObject({ current_version: 1, owner_id: people.creatorA.id });
    // Digits stay as written; Arabic ی/ک become Persian.
    expect(created.json()['blocks'][1]).toMatchObject({
      text: '۵ نکته برای Lavin CRM',
      dir: 'auto',
    });
    const v2 = await save(people.creatorA, draft, '"1"', [
      { type: 'heading', text: 'نوروز ۱۴۰۵' },
      paragraph('۷ نكته براي Lavin CRM', 'rtl'),
    ]);
    expect(v2.statusCode).toBe(201);
    expect(v2.json()['blocks'][1]['text']).toBe('۷ نکته برای Lavin CRM');
    const stale = await save(people.creatorA, draft, '"1"', [paragraph('x')]);
    expect(stale.statusCode).toBe(412);
    const v3 = await save(people.creatorA, draft, '"2"', [
      { type: 'heading', text: 'نوروز ۱۴۰۵' },
      paragraph('۷ نکته برای Lavin CRM', 'rtl'),
      { type: 'cta', dir: 'ltr', text: 'Sign up now' },
    ]);
    expect(v3.json()).toMatchObject({ current_version: 3, version: 3 });

    const diff = await call(people.viewerA, {
      method: 'GET',
      url: `/drafts/${draft}/diff?from=1&to=3`,
    });
    expect(diff.statusCode).toBe(200);
    const blocks = diff.json()['blocks'] as { op: string; words?: object[] }[];
    expect(blocks.map((item) => item.op)).toEqual(['same', 'changed', 'added']);
    expect(blocks[1]?.words).toEqual([
      { op: 'removed', text: '۵' },
      { op: 'added', text: '۷' },
      { op: 'same', text: ' نکته برای Lavin CRM' },
    ]);
    const missing = await call(people.viewerA, {
      method: 'GET',
      url: `/drafts/${draft}/diff?from=1&to=9`,
    });
    expect(missing.statusCode).toBe(404);

    const rollback = await call(people.creatorA, {
      method: 'POST',
      url: `/drafts/${draft}/versions/1/rollback`,
      ifMatch: '"3"',
    });
    expect(rollback.statusCode).toBe(201);
    expect(rollback.json()).toMatchObject({ current_version: 4 });
    expect(rollback.json()['blocks']).toEqual(created.json()['blocks']);
    const versions = await call(people.creatorA, {
      method: 'GET',
      url: `/drafts/${draft}/versions`,
    });
    expect(versions.json()['items'].map((item: { number: number }) => item.number)).toEqual([
      4, 3, 2, 1,
    ]);
    expect(versions.json()['items'][0]).toMatchObject({
      restored_from: 1,
      created_by: people.creatorA.id,
    });
    const v1 = await call(people.creatorA, { method: 'GET', url: `/drafts/${draft}/versions/1` });
    expect(v1.json()['blocks']).toEqual(created.json()['blocks']);
    const events = await pool.query<{ aggregate_version: number }>(
      `SELECT aggregate_version FROM evnt.outbox WHERE event_type = 'content.draft.changed.v1'
          AND aggregate_id = $1 ORDER BY aggregate_version`,
      [draft],
    );
    expect(events.rows.map((row) => Number(row.aggregate_version))).toEqual([1, 2, 3, 4]);
  });

  it('own-scope writers cannot save or roll back another writer’s draft; managers can', async () => {
    const other = await save(people.creator2A, draft, '"4"', [paragraph('نه')]);
    expect(other.statusCode).toBe(404);
    const back = await call(people.creator2A, {
      method: 'POST',
      url: `/drafts/${draft}/versions/2/rollback`,
      ifMatch: '"4"',
    });
    expect(back.statusCode).toBe(404);
    expect(await deniedAudits('content.draft.edit', people.creator2A.id)).toBe(2);
    expect(
      (await call(people.creator2A, { method: 'GET', url: `/drafts/${draft}` })).statusCode,
    ).toBe(200);
    const manager = await save(people.managerA, draft, '"4"', [paragraph('ویرایش مدیر')]);
    expect(manager.statusCode).toBe(201);
    const viewer = await save(people.viewerA, draft, '"5"', [paragraph('x')]);
    expect(viewer.statusCode).toBe(403);
  });

  it('hides drafts from other units (404 + audit) and refuses their creation there', async () => {
    for (const url of ['', '/versions', '/versions/1', '/diff?from=1&to=2', '/comments']) {
      const read = await call(people.managerB, { method: 'GET', url: `/drafts/${draft}${url}` });
      expect(read.statusCode).toBe(404);
    }
    expect(await deniedAudits('content.draft.view', people.managerB.id)).toBe(5);
    const comment = await call(people.managerB, {
      method: 'POST',
      url: `/drafts/${draft}/comments`,
      payload: { body: 'x' },
    });
    expect(comment.statusCode).toBe(404);
    expect(await deniedAudits('content.draft.comment', people.managerB.id)).toBe(1);
    const list = await call(people.managerB, { method: 'GET', url: '/drafts' });
    expect(list.json()['items']).toEqual([]);
    const create = await call(people.managerB, {
      method: 'POST',
      url: '/drafts',
      payload: { brand_id: ids.brandA, format: 'email', title: 'x' },
    });
    expect(create.statusCode).toBe(404);
    const viewer = await call(people.viewerA, {
      method: 'POST',
      url: '/drafts',
      payload: { brand_id: ids.brandA, format: 'email', title: 'x' },
    });
    expect(viewer.statusCode).toBe(403);
  });

  it('a mention writes one notification request → one in-app notification', async () => {
    const comment = await call(people.approverA, {
      method: 'POST',
      url: `/drafts/${draft}/comments`,
      payload: {
        body: 'لطفاً تیتر را کوتاه‌تر کنید',
        mentions: [people.creatorA.id, people.creatorA.id, people.approverA.id],
      },
    });
    expect(comment.statusCode).toBe(201);
    expect(comment.json()).toMatchObject({ version_number: 5, author_id: people.approverA.id });
    const { rows } = await pool.query<EventEnvelope & { id: string }>(
      `SELECT * FROM evnt.outbox WHERE event_type = 'notification.requested.v1'
          AND payload->>'draft_id' = $1`,
      [draft],
    );
    expect(rows).toHaveLength(1);
    const event = {
      ...rows[0],
      event_id: rows[0]?.id,
      occurred_at: new Date(rows[0]?.occurred_at ?? 0).toISOString(),
    } as EventEnvelope;
    expect(event.payload).toEqual({
      to_users: [people.creatorA.id],
      template: 'content.mentioned',
      draft_id: draft,
    });
    const options = { pool, consumer: 'notify-fanout', handler: notificationFanout() };
    expect(await handleOnce(options, event)).toBe(true);
    const inApp = await pool.query(
      `SELECT user_id, params FROM chnl.notification WHERE request_event_id = $1 AND channel = 'in_app'`,
      [event.event_id],
    );
    expect(inApp.rows).toEqual([{ user_id: people.creatorA.id, params: { draft_id: draft } }]);
    const listed = await call(people.viewerA, { method: 'GET', url: `/drafts/${draft}/comments` });
    expect(listed.json()['items']).toHaveLength(1);
    const unknown = await call(people.creatorA, {
      method: 'POST',
      url: `/drafts/${draft}/comments`,
      payload: { body: 'x', mentions: [randomUUID()] },
    });
    expect(unknown.statusCode).toBe(422);
    const viewer = await call(people.viewerA, {
      method: 'POST',
      url: `/drafts/${draft}/comments`,
      payload: { body: 'x' },
    });
    expect(viewer.statusCode).toBe(403);
    const detail = await call(people.viewerA, { method: 'GET', url: `/drafts/${draft}` });
    const names = (detail.json()['people'] as { id: string }[]).map((item) => item.id).sort();
    expect(names).toEqual([people.approverA.id, people.creatorA.id, people.managerA.id].sort());
  });

  it('refuses an image asset with an expired licence (409) and an unknown one (422)', async () => {
    const image = { type: 'image', text: 'پوستر', asset_id: ids.asset };
    const ok = await save(people.managerA, draft, '"5"', [image]);
    expect(ok.statusCode).toBe(201);
    await pool.query(
      "UPDATE cntn.asset SET licence_expires_at = now() - interval '1 day' WHERE id = $1",
      [ids.asset],
    );
    const expired = await save(people.managerA, draft, '"6"', [image, paragraph('تازه')]);
    expect(expired.statusCode).toBe(409);
    expect(expired.json()['code']).toBe('ASSET_LICENCE_EXPIRED');
    const restore = await call(people.managerA, {
      method: 'POST',
      url: `/drafts/${draft}/versions/6/rollback`,
      ifMatch: '"6"',
    });
    expect(restore.json()['code']).toBe('ASSET_LICENCE_EXPIRED');
    const unknown = await save(people.managerA, draft, '"6"', [
      { ...image, asset_id: randomUUID() },
    ]);
    expect(unknown.statusCode).toBe(422);
    const noAsset = await save(people.managerA, draft, '"6"', [{ type: 'image', text: 'x' }]);
    expect(noAsset.statusCode).toBe(400);
    const otherUnit = await save(people.managerA, draft, '"6"', [
      { ...image, asset_id: ids.assetB },
    ]);
    expect(otherUnit.json()['code']).toBe('UNKNOWN_ASSET');
  });
});
