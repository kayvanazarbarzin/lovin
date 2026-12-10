// What the load run starts from (T-415), written into a fresh `lavin-load` project: the AT-12
// organisation (unit, sales/content teams, brand, content board, BPMN definitions), a rework form
// with a reason on the content review task, 200 users plus one writer, and their data — leads
// owned by the sales agents, one Bale conversation per agent, and content drafts under review.
// Seeding writes as the migrator (as AT-12) or through the API as the users themselves.
import { randomUUID } from 'node:crypto';
import { storeInbound } from '@lavin/channel-gateway';
import { TASK_FORMS_KEY } from '@lavin/settings';
import type pg from 'pg';
import { apiAs, waitFor } from './http.ts';
import { adminToken, ensureTestClient } from './keycloak.ts';
import { USERS, type Group } from './load-mix.ts';
import { inBatches, tokenSource, type VirtualUser } from './load-users.ts';
import { deployProcesses, seedBaleAccount, seedOrg, seedPerson, type Org } from './seed.ts';

const ROLES: Record<Group, string> = {
  agent: 'sales_agent',
  manager: 'sales_manager',
  reviewer: 'marketing_manager',
};

/** The rework move of the review task needs a reason (T-316): a form field for it. */
const FORMS = {
  forms: {
    'BPM-CONTENT-01:review': {
      type: 'object',
      properties: { reason: { type: 'string', title: { fa: 'دلیل' }, maxLength: 2000 } },
    },
  },
};

export async function setReworkForm(pool: pg.Pool, tenant: string) {
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4)`,
    [TASK_FORMS_KEY, tenant, JSON.stringify(FORMS), randomUUID()],
  );
}

interface Wanted {
  group: Group | 'writer';
  index: number;
}

/** Realm users with profiles and role bindings; a fresh admin token per batch (it lives 60 s). */
export async function seedUsers(pool: pg.Pool, tenant: string, org: Org) {
  const wanted: Wanted[] = [{ group: 'writer', index: 0 }];
  for (const [group, count] of Object.entries(USERS) as [Group, number][])
    for (let index = 0; index < count; index += 1) wanted.push({ group, index });
  const people = [];
  for (let start = 0; start < wanted.length; start += 20) {
    const admin = await adminToken(
      process.env['KEYCLOAK_ADMIN_USER'] ?? 'admin',
      String(process.env['KEYCLOAK_ADMIN_PASSWORD']),
    );
    if (start === 0) await ensureTestClient(admin);
    const batch = await inBatches(wanted.slice(start, start + 20), 5, (item) => {
      const sales = item.group === 'agent' || item.group === 'manager';
      return seedPerson(pool, admin, {
        tenant,
        org,
        role: item.group === 'writer' ? 'marketing_manager' : ROLES[item.group],
        key: `load-${item.group}-${item.index}`,
        teams: sales ? [org.salesTeam] : [],
        unit: !sales,
      }).then((person) => ({ ...item, person }));
    });
    people.push(...batch);
  }
  const [writer, ...rest] = people;
  if (!writer) throw new Error('no writer');
  const users = rest.map((item): VirtualUser => ({
    group: item.group as Group,
    person: item.person,
    token: tokenSource(item.person.user),
    busy: false,
  }));
  return { writer: { ...writer.person, token: tokenSource(writer.person.user) }, users };
}

/** Every user logs in once (slowly: password hashing is Keycloak's costliest call). */
export async function logIn(users: { token: () => Promise<string> }[]) {
  await inBatches(users, 4, (user) => user.token());
}

/** `perAgent` leads created by each agent through the API (the owner is the creator). */
export async function seedLeads(api: string, agents: VirtualUser[], perAgent: number) {
  const work = agents.flatMap((agent) => Array.from({ length: perAgent }, () => agent));
  let made = 0;
  await inBatches(work, 8, async (agent) => {
    const phone = `+98935${String(1_000_000 + made).padStart(7, '0')}`;
    const body = { source: 'manual', full_name: `سرنخ اولیه ${made}`, phone };
    made += 1;
    const answer = await apiAs(api, agent.token)('POST', '/leads', { body });
    if (answer.status !== 201) throw new Error(`seed lead: ${answer.status}`);
  });
  return made;
}

const ROUTED = `
  SELECT m.external_message_id AS external, m.conversation_id FROM chnl.message m
    JOIN evnt.outbox o ON o.event_type = 'message.received.v1' AND o.aggregate_id = m.id
    JOIN evnt.inbox i ON i.consumer = 'inbox-router' AND i.event_id = o.id
   WHERE m.external_message_id = ANY($1)`;

/** A customer's Bale message per external id, as the channel gateway stores it. */
async function storeMessages(pool: pg.Pool, tenant: string, external: string[]) {
  const account = { id: await seedBaleAccount(pool, tenant), tenantId: tenant };
  for (const externalId of external) {
    const chat = externalId.split(':')[0] ?? externalId;
    const message = { chatId: chat, externalId, senderId: chat, attachments: [] };
    const text = 'سلام، سفارش من کی می‌رسد؟';
    const date = Math.floor(Date.now() / 1000) - 60;
    await storeInbound(pool, { ...account, provider: 'bale' }, { ...message, text, date });
  }
}

/** One Bale conversation per agent, routed by the worker, then given to the agent in its team. */
export async function seedConversations(
  pool: pg.Pool,
  input: { tenant: string; team: string; agents: VirtualUser[] },
) {
  const stamp = Date.now();
  const external = input.agents.map((_, index) => `${7000 + index}:${stamp}`);
  await storeMessages(pool, input.tenant, external);
  type Routed = { external: string; conversation_id: string };
  const routed = await waitFor(
    'inbox routing of the Bale messages',
    async () => {
      const { rows } = await pool.query<Routed>(ROUTED, [external]);
      return rows.length === external.length ? rows : undefined;
    },
    300,
  );
  const conversationOf = new Map(routed.map((row) => [row.external, row.conversation_id]));
  for (const [index, agent] of input.agents.entries()) {
    const conversation = conversationOf.get(external[index] ?? '');
    if (!conversation) throw new Error('a seeded message has no conversation');
    agent.conversation = conversation;
    await pool.query('UPDATE chnl.conversation SET team_id = $2, assignee_id = $3 WHERE id = $1', [
      conversation,
      input.team,
      agent.person.id,
    ]);
  }
}

/** `count` drafts written and submitted; returns the engine instances of their review cards. */
export async function seedDrafts(
  pool: pg.Pool,
  input: { api: string; writer: () => Promise<string>; brand: string; count: number },
) {
  const writer = apiAs(input.api, input.writer);
  const ids = await inBatches(
    Array.from({ length: input.count }, (_, n) => n),
    6,
    async (n) => {
      const draft = await writer<{ id: string }>('POST', '/drafts', {
        body: {
          brand_id: input.brand,
          format: 'caption',
          title: `پیش‌نویس آزمون بار ${n}`,
          blocks: [{ type: 'paragraph', dir: 'rtl', text: 'متن کوتاه برای آزمون بار.' }],
        },
      });
      if (draft.status !== 201) throw new Error(`seed draft: ${draft.status}`);
      const submitted = await writer('POST', `/drafts/${draft.body.id}/submit`, { ifMatch: '"1"' });
      if (submitted.status !== 202) throw new Error(`seed submit: ${submitted.status}`);
      return draft.body.id;
    },
  );
  return waitFor(
    `${input.count} review cards`,
    async () => {
      const { rows } = await pool.query<{ instance: string }>(
        `SELECT process_instance_id AS instance FROM task.task
          WHERE related_id = ANY($1) AND task_key = 'review'`,
        [ids],
      );
      return rows.length === ids.length ? rows.map((row) => row.instance) : undefined;
    },
    600,
  );
}

const LEADS_PER_AGENT = 3;
const DRAFTS = 60;

/** The load run's starting point (T-415), also under the chaos run's traffic (T-418). */
export async function seedWorld(pool: pg.Pool, input: { tenant: string; api: string }) {
  const { tenant, api } = input;
  const org = await seedOrg(pool, tenant);
  await deployProcesses();
  await setReworkForm(pool, tenant);
  const { writer, users } = await seedUsers(pool, tenant, org);
  await logIn([writer, ...users]);
  const agents = users.filter((user) => user.group === 'agent');
  const leads = await seedLeads(api, agents, LEADS_PER_AGENT);
  await seedConversations(pool, { tenant, team: org.salesTeam, agents });
  const instances = await seedDrafts(pool, {
    api,
    writer: writer.token,
    brand: org.brand,
    count: DRAFTS,
  });
  return {
    org,
    users,
    seeded: { leads, conversations: agents.length, drafts: instances.length, instances },
  };
}
