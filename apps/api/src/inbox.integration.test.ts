// @integration — T-209 on a migrated database with the real permission matrix: inbox list, assign,
// note, tag, takeover and reply are scoped (allow, deny without permission, 404 for another team),
// audited and evented; a reply goes out once through the outbox and the gateway's claim; an overdue
// first response gives one `inbox.sla.breached.v1`; the SSE stream only carries visible changes.
import { randomUUID } from 'node:crypto';
import { sendWebchat, type WebchatSend } from '@lavin/channel-gateway';
import type { TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { markSlaBreaches } from './modules/inbox/index.ts';
import { startInboxApi, type InboxApi } from './test-support/inbox.ts';

let api: InboxApi;
let supervisorA: TestPerson;
let supervisorB: TestPerson;
let agentA: TestPerson;

beforeAll(async () => {
  api = await startInboxApi();
  ({ supervisorA, supervisorB, agentA } = api.people);
}, 300_000);

afterAll(async () => {
  await api?.close();
});

const ids = (response: { json: () => { items: { id: string }[] } }) =>
  response.json().items.map((item) => item.id);

describe('unified inbox API (T-209)', () => {
  it('lists only conversations in scope; assign is a supervisor action of the own team', async () => {
    const conversation = await api.inbound('سلام، سفارشم کجاست؟', { team: api.teamA });
    expect(ids(await api.call(supervisorA, 'GET', ''))).toContain(conversation);
    expect(ids(await api.call(supervisorB, 'GET', ''))).not.toContain(conversation);
    expect(ids(await api.call(agentA, 'GET', ''))).not.toContain(conversation);

    const to = { assignee_id: agentA.id };
    expect((await api.call(agentA, 'POST', `${conversation}/assign`, to)).statusCode).toBe(403);
    expect((await api.call(supervisorB, 'POST', `${conversation}/assign`, to)).statusCode).toBe(
      404,
    );
    const stale = await api.call(supervisorA, 'POST', `${conversation}/assign`, {
      ...to,
      ifMatch: '"999"',
    });
    expect(stale.statusCode).toBe(412);
    const assigned = await api.call(supervisorA, 'POST', `${conversation}/assign`, to);
    expect(assigned.statusCode).toBe(200);
    expect(assigned.json()).toMatchObject({ conversation: { assignee_id: agentA.id } });
    expect(ids(await api.call(agentA, 'GET', '?assignee=me'))).toEqual([conversation]);
    expect(await api.audits(conversation)).toEqual(['inbox.conversation.assign']);
    expect(await api.changes(conversation)).toEqual(['opened', 'assigned']);
    // The agent's 403 (guard) and the other team's 404 are both audited.
    expect(await api.deniedCount('channels.inbox.assign')).toBe(2);
  });

  it('notes, tags and takeover by the assignee; another team gets 404', async () => {
    const conversation = await api.inbound('مشکل پرداخت دارم', {
      team: api.teamA,
      assignee: agentA.id,
    });
    const note = { text: 'مشتری قبلاً هم تماس گرفته' };
    expect((await api.call(supervisorB, 'POST', `${conversation}/notes`, note)).statusCode).toBe(
      404,
    );
    const added = await api.call(agentA, 'POST', `${conversation}/notes`, note);
    expect(added.statusCode).toBe(201);
    const tags = { tags: ['پرداخت', 'پرداخت', ' فوري '] };
    const tagged = await api.call(agentA, 'PUT', `${conversation}/tags`, tags);
    expect(tagged.json()).toMatchObject({ conversation: { tags: ['پرداخت', 'فوری'] } });
    const human = await api.call(agentA, 'POST', `${conversation}/takeover`, {
      handled_by: 'human',
    });
    expect(human.json()).toMatchObject({ conversation: { handled_by: 'human' } });
    expect(ids(await api.call(agentA, 'GET', `?tag=${encodeURIComponent('فوری')}`))).toEqual([
      conversation,
    ]);

    const thread = await api.call(agentA, 'GET', `${conversation}/messages`);
    const items = thread.json<{ items: { direction: string; body: string }[] }>().items;
    expect(items.map((item) => item.direction)).toEqual(['in', 'note']);
    expect(await api.audits(conversation)).toEqual([
      'inbox.conversation.note',
      'inbox.conversation.tag',
      'inbox.conversation.takeover',
    ]);
    expect(await api.changes(conversation)).toEqual(['opened', 'note', 'tagged', 'takeover']);
  });

  it('a reply is written with its send request once and the gateway sends it once', async () => {
    const conversation = await api.inbound('قیمت را بفرستید', { team: api.teamA });
    const body = { text: 'سلام، قیمت را ایمیل کردیم.', client_msg_id: randomUUID() };
    expect((await api.call(supervisorB, 'POST', `${conversation}/messages`, body)).statusCode).toBe(
      404,
    );
    const first = await api.call(supervisorA, 'POST', `${conversation}/messages`, body);
    expect(first.statusCode).toBe(202);
    const again = await api.call(supervisorA, 'POST', `${conversation}/messages`, body);
    expect(again.json<{ message_id: string }>().message_id).toBe(
      first.json<{ message_id: string }>().message_id,
    );
    expect(first.json()).toMatchObject({ conversation: { handled_by: 'human', sla_due_at: null } });

    const requests = await api.sendRequests(conversation);
    expect(requests).toHaveLength(1);
    const payload = requests[0] as WebchatSend;
    expect(await sendWebchat(api.pool, payload)).toBe('sent');
    expect(await sendWebchat(api.pool, payload)).toBe('duplicate'); // replayed delivery
    const { rows } = await api.pool.query(
      `SELECT m.author_type, m.author_id, array_agg(r.status ORDER BY r.id) AS receipts
         FROM chnl.message m JOIN chnl.delivery_receipt r ON r.message_id = m.id
        WHERE m.conversation_id = $1 AND m.direction = 'out' GROUP BY m.id`,
      [conversation],
    );
    expect(rows).toEqual([
      { author_type: 'agent', author_id: supervisorA.id, receipts: ['queued', 'sent'] },
    ]);
    expect(await api.audits(conversation)).toEqual(['inbox.conversation.reply']);
  });

  it('an overdue first response is announced once; a reply clears it', async () => {
    const conversation = await api.inbound('کسی جواب نمی‌دهد؟', { team: api.teamA });
    await api.pool.query(
      "UPDATE chnl.conversation SET sla_due_at = now() - interval '1 minute' WHERE id = $1",
      [conversation],
    );
    expect(await markSlaBreaches(api.pool)).toBeGreaterThanOrEqual(1);
    expect(await markSlaBreaches(api.pool)).toBe(0);
    expect(await api.breaches(conversation)).toBe(1);
    expect(ids(await api.call(supervisorA, 'GET', '?breached=true'))).toContain(conversation);
    const body = { text: 'پوزش، بررسی می‌کنیم.', client_msg_id: randomUUID() };
    const replied = await api.call(supervisorA, 'POST', `${conversation}/messages`, body);
    expect(replied.json()).toMatchObject({ conversation: { sla_breached_at: null } });
  });

  it('the SSE stream carries changes of visible conversations only', async () => {
    const conversation = await api.inbound('پیام زنده', { team: api.teamA });
    const seenByA = api.stream(supervisorA);
    const seenByB = api.stream(supervisorB);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const note = { text: 'یادداشت زنده' };
    expect((await api.call(supervisorA, 'POST', `${conversation}/notes`, note)).statusCode).toBe(
      201,
    );
    const eventsA = await seenByA.until((data) => data.includes(conversation));
    const eventsB = await seenByB.until(() => false, 1_500);
    expect(eventsA).toContain('"change":"note"');
    expect(eventsB).not.toContain(conversation);
  });
});
