// @integration — T-209: merging two conversations of one linked contact (supervisor of the team only;
// another team 404, an agent 403, a different contact 422). The source is hidden and refuses actions,
// its messages appear in the target's thread, and its next inbound message routes the target.
// Canned replies come from the tenant setting.
import { randomUUID } from 'node:crypto';
import type { TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

/** Links the conversation to CRM contact `contactId` (as identity resolution would). */
async function link(conversationId: string, contactId: string) {
  await api.pool.query(
    `WITH identity AS (
       INSERT INTO cust.identity (tenant_id, crm_contact_id, identity_type, identity_value,
         confidence, verification, linked_by)
       SELECT c.tenant_id, $2, 'webchat', c.external_chat_id, 1, 'agent_confirmed', 'test'
         FROM chnl.conversation c WHERE c.id = $1
       RETURNING id)
     UPDATE chnl.conversation SET identity_id = (SELECT id FROM identity) WHERE id = $1`,
    [conversationId, contactId],
  );
}

describe('inbox merge and canned replies (T-209)', () => {
  it('merges conversations of one contact into one thread', async () => {
    const target = await api.inbound('اولین پیام', { team: api.teamA });
    const visitor = randomUUID();
    const source = await api.inbound('پیام از مرورگر دیگر', { team: api.teamA, chatId: visitor });
    const other = await api.inbound('مشتری دیگر', { team: api.teamA });
    await link(target, '901');
    await link(source, '901');
    await link(other, '902');

    const body = { source_id: source };
    expect((await api.call(agentA, 'POST', `${target}/merge`, body)).statusCode).toBe(403);
    expect((await api.call(supervisorB, 'POST', `${target}/merge`, body)).statusCode).toBe(404);
    const mismatch = await api.call(supervisorA, 'POST', `${target}/merge`, { source_id: other });
    expect(mismatch.statusCode).toBe(422);
    const merged = await api.call(supervisorA, 'POST', `${target}/merge`, body);
    expect(merged.statusCode).toBe(200);

    const list = await api.call(supervisorA, 'GET', '');
    const listed = list.json<{ items: { id: string }[] }>().items.map((item) => item.id);
    expect(listed).toContain(target);
    expect(listed).not.toContain(source);
    const note = { text: 'نباید ثبت شود' };
    expect((await api.call(supervisorA, 'POST', `${source}/notes`, note)).statusCode).toBe(409);
    expect(await api.audits(target)).toEqual(['inbox.conversation.merge']);
    expect(await api.changes(source)).toEqual(['opened', 'merged']);

    await api.inbound('دوباره سلام', { chatId: visitor });
    expect(await api.changes(target)).toEqual(['opened', 'merged', 'message']);
    const thread = await api.call(supervisorA, 'GET', `${target}/messages`);
    const bodies = thread.json<{ items: { body: string }[] }>().items.map((item) => item.body);
    expect(bodies).toEqual(['اولین پیام', 'پیام از مرورگر دیگر', 'دوباره سلام']);
  });

  it('serves the tenant canned replies to agents who may send', async () => {
    const replies = [{ key: 'greeting', title: 'خوشامد', text: 'سلام، چطور کمکتان کنیم؟' }];
    await api.pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
       SELECT 'inbox.canned_replies', tenant_id, 'prod', $1, 1, 'active', $2
         FROM orgs.team WHERE id = $3`,
      [JSON.stringify(replies), randomUUID(), api.teamA],
    );
    const response = await api.app.inject({
      method: 'GET',
      url: '/api/v1/inbox/canned-replies',
      headers: agentA.headers,
    });
    expect(response.json()).toEqual({ items: replies });
  });
});
