// @integration — T-117 card extras: dependency cycles refused and open dependencies block a
// terminal move; a mention creates one notification; bulk transition skips the cards the caller
// may not move and reports them; subtasks, checklist and card detail with cross-team denial.
// T-569: the detail names its board and its people (those on the card and the active teammates).
import { randomUUID } from 'node:crypto';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { createPerson, disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { notificationFanout } from './modules/notify/index.ts';
import { caller, startBoardApi, type BoardApi } from './test-support/board.ts';

disableRyukOnWindows();
let api: BoardApi;
let lead: ReturnType<typeof caller>;
let outsider: ReturnType<typeof caller>;

beforeAll(async () => {
  api = await startBoardApi();
  lead = caller(api, api.people.lead);
  outsider = caller(api, api.people.outsider);
}, 300_000);

afterAll(async () => {
  await api?.stop();
});

const link = (task: string, dependsOn: string) =>
  lead('POST', `/tasks/${task}/dependencies`, { depends_on_id: dependsOn });

describe('T-117 dependencies', () => {
  it('refuses a dependency cycle (direct, indirect and self) with 409', async () => {
    const [a, b, c] = [
      await api.card('الف', api.teams.a),
      await api.card('ب', api.teams.a),
      await api.card('ج', api.teams.a),
    ];
    expect((await link(a, b)).statusCode).toBe(204);
    expect((await link(b, c)).statusCode).toBe(204);
    for (const [from, to] of [
      [b, a],
      [c, a],
      [a, a],
    ] as const) {
      const refused = await link(from, to);
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ code: 'DEPENDENCY_CYCLE' });
    }
    const { rows } = await api.pool.query(
      'SELECT count(*)::int AS n FROM task.dependency WHERE task_id = ANY($1)',
      [[a, b, c]],
    );
    expect(rows[0]).toEqual({ n: 2 });
  });

  it('blocks a move into a terminal column until the dependency is done', async () => {
    const [blocked, blocker] = [
      await api.card('منتظر', api.teams.a),
      await api.card('پیش‌نیاز', api.teams.a),
    ];
    await link(blocked, blocker);
    const move = (id: string, version: number) =>
      lead('POST', `/tasks/${id}/transition`, {
        target_column_id: api.board.done,
        expected_version: version,
      });
    const refused = await move(blocked, 1);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ detail: 'blocked_by_dependency' });
    expect((await move(blocker, 1)).statusCode).toBe(200);
    expect((await move(blocked, 1)).statusCode).toBe(200);
  });

  it('cannot link to a card outside the caller scope (404)', async () => {
    const mine = await api.card('من', api.teams.a);
    const theirs = await api.card('آنها', api.teams.b);
    expect((await link(mine, theirs)).statusCode).toBe(404);
  });

  it('hides a linked card after it changes teams and refuses to unlink it', async () => {
    const mine = await api.card('کارت', api.teams.a);
    const other = await api.card('وابستگی', api.teams.a);
    expect((await link(mine, other)).statusCode).toBe(204);
    await api.pool.query('UPDATE task.task SET team_id = $1 WHERE id = $2', [api.teams.b, other]);
    expect((await lead('GET', `/tasks/${mine}`)).json().depends_on).toEqual([]);
    expect((await lead('DELETE', `/tasks/${mine}/dependencies/${other}`)).statusCode).toBe(404);
  });
});

describe('T-117 mentions', () => {
  it('one comment → one notification per mentioned user, never the author', async () => {
    const card = await api.card('بحث', api.teams.a);
    const { colleague } = api.people;
    const mentions = [colleague.id, colleague.id, api.people.lead.id];
    const posted = await lead('POST', `/tasks/${card}/comments`, { body: 'لطفا ببینید', mentions });
    expect(posted.statusCode).toBe(201);
    const { rows } = await api.pool.query<EventEnvelope & { id: string }>(
      `SELECT * FROM evnt.outbox WHERE event_type = 'notification.requested.v1' AND payload->>'task_id' = $1`,
      [card],
    );
    expect(rows).toHaveLength(1);
    const event = {
      ...rows[0],
      event_id: rows[0]?.id,
      occurred_at: new Date(rows[0]?.occurred_at ?? 0).toISOString(),
    } as EventEnvelope;
    expect(event.payload).toMatchObject({ to_users: [colleague.id], template: 'task.mentioned' });
    const options = { pool: api.pool, consumer: 'notify-fanout', handler: notificationFanout() };
    expect(await handleOnce(options, event)).toBe(true);
    expect(await handleOnce(options, event)).toBe(false);
    const inApp = await api.pool.query(
      `SELECT user_id FROM chnl.notification WHERE request_event_id = $1 AND channel = 'in_app'`,
      [event.event_id],
    );
    expect(inApp.rows).toEqual([{ user_id: colleague.id }]);
    const unknown = await lead('POST', `/tasks/${card}/comments`, {
      body: 'x',
      mentions: [randomUUID()],
    });
    expect(unknown.statusCode).toBe(422);
  });
});

describe('T-117 bulk transition', () => {
  it('moves the allowed cards and reports the skipped ones', async () => {
    const ok = await api.card('مجاز', api.teams.a);
    const foreign = await api.card('تیم دیگر', api.teams.b);
    const stale = await api.card('قدیمی', api.teams.a);
    const response = await lead('POST', '/tasks/bulk/transition', {
      target_column_id: api.board.doing,
      items: [
        { id: ok, expected_version: 1 },
        { id: foreign, expected_version: 1 },
        { id: stale, expected_version: 7 },
      ],
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.moved.map((task: { id: string }) => task.id)).toEqual([ok]);
    expect(body.skipped).toEqual([
      { id: foreign, reason: 'not_found' },
      { id: stale, reason: 'version_conflict' },
    ]);
    const { rows } = await api.pool.query(
      'SELECT id, column_id FROM task.task WHERE id = ANY($1) ORDER BY title',
      [[ok, foreign, stale]],
    );
    expect(rows.find((row) => row.id === foreign)?.column_id).toBe(api.board.todo);
    const denied = await api.pool.query(
      `SELECT 1 FROM logs.audit_event WHERE entity_id = $1 AND outcome = 'denied'`,
      [foreign],
    );
    expect(denied.rowCount).toBe(1);
  });
});

describe('T-117 subtasks, checklist and detail', () => {
  it('creates a subtask and checklist items, shows them on the card, hides it from other teams', async () => {
    const parent = await api.card('والد', api.teams.a);
    const sub = await lead('POST', `/tasks/${parent}/subtasks`, { title: 'فرزند' });
    expect(sub.statusCode).toBe(201);
    expect(sub.json()).toMatchObject({
      column_id: api.board.todo,
      team_id: api.teams.a,
      assignee_id: api.people.lead.id,
    });
    const item = await lead('POST', `/tasks/${parent}/checklist`, { title: 'گام یک' });
    expect(item.statusCode).toBe(201);
    const itemId = item.json().id as string;
    const done = await lead('PATCH', `/tasks/${parent}/checklist/${itemId}`, {
      done: true,
      expected_version: 1,
    });
    expect(done.json()).toMatchObject({ done: true, version: 2 });
    expect(
      (
        await lead('PATCH', `/tasks/${parent}/checklist/${itemId}`, {
          done: false,
          expected_version: 1,
        })
      ).statusCode,
    ).toBe(412);
    const detail = (await lead('GET', `/tasks/${parent}`)).json();
    expect(detail.subtasks.map((task: { title: string }) => task.title)).toEqual(['فرزند']);
    expect(detail.checklist).toEqual([expect.objectContaining({ title: 'گام یک', done: true })]);
    expect((await outsider('GET', `/tasks/${parent}`)).statusCode).toBe(404);
    expect(
      (await outsider('POST', `/tasks/${parent}/checklist`, { title: 'نفوذ' })).statusCode,
    ).toBe(404);
  });
});

describe('T-569 card detail names its board and people', () => {
  const person = (team: string) =>
    createPerson(api.pool, api.issuer, {
      tenantId: api.tenant,
      role: 'support_supervisor',
      teams: [team],
    });
  const leave = (userId: string) =>
    api.pool.query('DELETE FROM orgs.team_member WHERE team_id = $1 AND user_id = $2', [
      api.teams.a,
      userId,
    ]);

  it('lists the people on the card and the active teammates, nobody else', async () => {
    const card = await api.card('افراد', api.teams.a);
    const [writer, uploader, teammate, disabled, mentioned, stranger] = await Promise.all([
      person(api.teams.a),
      person(api.teams.a),
      person(api.teams.a),
      person(api.teams.a),
      person(api.teams.b),
      person(api.teams.b),
    ]);
    const { outsider } = api.people;
    await api.pool.query('UPDATE task.task SET assignee_id = $1 WHERE id = $2', [
      outsider.id,
      card,
    ]);
    const comment = { body: 'نظر', mentions: [mentioned.id] };
    expect((await caller(api, writer)('POST', `/tasks/${card}/comments`, comment)).statusCode).toBe(
      201,
    );
    const upload = await api.app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${card}/attachments?file_name=note.txt`,
      headers: { ...uploader.headers, 'content-type': 'text/plain' },
      payload: Buffer.from('یادداشت'),
    });
    expect(upload.statusCode).toBe(201);
    // Off the team now: named only for what they did on the card.
    await Promise.all([leave(writer.id), leave(uploader.id)]);
    await api.pool.query("UPDATE orgs.user_profile SET status = 'disabled' WHERE id = $1", [
      disabled.id,
    ]);
    const detail = (await lead('GET', `/tasks/${card}`)).json();
    expect(detail.board_id).toBe(api.board.id);
    const ids = detail.people.map((entry: { id: string }) => entry.id);
    const expected = [api.people.lead, api.people.colleague, outsider, writer, uploader, mentioned];
    expect([...ids].sort()).toEqual([...expected.map((entry) => entry.id), teammate.id].sort());
    expect(ids).not.toContain(disabled.id);
    expect(ids).not.toContain(stranger.id);
    expect(detail.people[0]).toEqual({ id: expect.any(String), display_name: expect.any(String) });
  });
});
