// Security sweep (T-417): the victim tenant — one row of every resource a path id can name, in
// plain SQL so the sweep does not depend on the flows that normally create them. The sweep then
// asks for these ids as an administrator of another tenant (expects 404) and as this tenant's
// own administrator (expects the row, for GET routes).
import { randomUUID } from 'node:crypto';
import { recordAggregateId } from '@lavin/crm-adapter';
import { rubricSchema } from '@lavin/eval-service';
import type pg from 'pg';
import { seedContent } from './sweep-seed-content.ts';

export type Ids = Record<string, string>;
type Values = Record<string, unknown>;
type Add = ReturnType<typeof inserter>;

// Child rows that take their tenant from the parent row.
const WITHOUT_TENANT = new Set(['task.board_column', 'task.dependency']);

/** Inserts one row for the tenant and returns its `id` (or the given `key` column). */
export function inserter(db: pg.Pool, tenant: string) {
  return async (table: string, values: Values, key = 'id'): Promise<string> => {
    const row = WITHOUT_TENANT.has(table) ? values : { tenant_id: tenant, ...values };
    const columns = Object.keys(row);
    const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ');
    const { rows } = await db.query<Record<string, string>>(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders}) RETURNING ${key}`,
      Object.values(row),
    );
    const id = rows[0]?.[key];
    if (!id) throw new Error(`${table}: no ${key}`);
    return String(id);
  };
}

export interface Victim {
  tenant: string;
  unit: string;
  team: string;
  owner: string;
  member: string;
}

export async function seedVictim(db: pg.Pool, victim: Victim): Promise<Ids> {
  const add = inserter(db, victim.tenant);
  const ids: Ids = { unit: victim.unit, team: victim.team, member: victim.member };
  Object.assign(ids, await seedWork(add, victim), await seedSupport(add, victim));
  Object.assign(ids, await seedChannels(add, victim));
  Object.assign(
    ids,
    await seedCalls(add),
    await seedCrm(add, victim),
    await seedMeeting(add, victim),
  );
  Object.assign(ids, await seedAi(add, victim, await seedEval(add, victim)));
  Object.assign(ids, await seedContent(add, { ...victim, account: ids['channelAccount'] ?? '' }));
  return ids;
}

async function seedWork(add: Add, victim: Victim): Promise<Ids> {
  const board = await add('task.board', { key: 'sweep', name: 'تابلو', owner_team: victim.team });
  const column = await add('task.board_column', {
    board_id: board,
    key: 'todo',
    name: 'انجام',
    position: 0,
  });
  await add('task.board_column', { board_id: board, key: 'done', name: 'پایان', position: 1 });
  const card = { board_id: board, column_id: column, kind: 'standalone', team_id: victim.team };
  const task = await add('task.task', { ...card, title: 'کارت' });
  const otherTask = await add('task.task', { ...card, title: 'کارت دیگر' });
  await add('task.dependency', { task_id: task, depends_on_id: otherTask }, 'task_id');
  const file = {
    object_key: `${victim.tenant}/sweep.png`,
    file_name: 'sweep.png',
    file_type: 'png',
  };
  const media = { media_type: 'image/png', size_bytes: 1, scan_status: 'clean' };
  return {
    board,
    task,
    otherTask,
    checklistItem: await add('task.checklist_item', { task_id: task, title: 'گام' }),
    attachment: await add('task.attachment', {
      task_id: task,
      ...file,
      ...media,
      uploaded_by: victim.owner,
    }),
    view: await add('task.saved_view', {
      board_id: board,
      owner_id: victim.owner,
      name: 'نما',
      swimlane: 'none',
    }),
  };
}

async function seedSupport(add: Add, victim: Victim): Promise<Ids> {
  const workflow = { key: 'SWEEP-ONE', kind: 'bpmn', version: 1, xml: '<definitions/>' };
  const ticket = { title: 'پرونده', source: 'manual', team_id: victim.team };
  return {
    workflowDefinition: await add('task.workflow_definition', workflow),
    case: await add('care.ticket', ticket),
    calendar: await add('orgs.work_calendar', { name: 'تقویم' }),
  };
}

async function seedChannels(add: Add, victim: Victim): Promise<Ids> {
  const channelAccount = await add('chnl.account', {
    provider: 'bale',
    alias: 'sweep-bale',
    display_name: 'بله',
    business_unit_id: victim.unit,
  });
  const chat = { account_id: channelAccount };
  const conversation = await add('chnl.conversation', {
    ...chat,
    external_chat_id: 'chat-1',
    team_id: victim.team,
  });
  const message = {
    ...chat,
    conversation_id: conversation,
    direction: 'in',
    author_type: 'contact',
  };
  await add('chnl.message', { ...message, body: 'سلام' });
  return {
    channelAccount,
    conversation,
    broadcast: await add('chnl.broadcast', {
      ...chat,
      body: 'پیام',
      contact_ids: ['contact-1'],
      created_by: victim.owner,
    }),
    notification: await add('chnl.notification', {
      request_event_id: randomUUID(),
      user_id: victim.owner,
      channel: 'in_app',
      template: 'content.mentioned',
      status: 'delivered',
    }),
  };
}

async function seedCalls(add: Add): Promise<Ids> {
  const ctiConnection = await add('call.pbx_connection', {
    name: 'مرکز',
    host: 'pbx.example',
    port: 5038,
  });
  const call = await add('call.call', {
    connection_id: ctiConnection,
    linkedid: 'sweep.1',
    direction: 'inbound',
    started_at: new Date(),
  });
  const recording = await add('call.recording', {
    call_id: call,
    storage: 'pbx',
    locator: 'sweep.wav',
    retain_until: new Date(Date.now() + 86_400_000),
  });
  return { ctiConnection, call, recording };
}

async function seedCrm(add: Add, victim: Victim): Promise<Ids> {
  const ids: Ids = {};
  // Corteza record ids are numeric.
  for (const [index, entity] of ['lead', 'contact', 'account', 'deal'].entries()) {
    const recordId = String(910_000 + index);
    const record = { entity, record_id: recordId, revision: 1, fields: {} };
    await add('sale.crm_record', { ...record, changed_at: new Date() }, 'record_id');
    ids[entity] = recordAggregateId(victim.tenant, entity, recordId);
  }
  ids['leadMerge'] = await add('sale.lead_merge', {
    kept_record_id: '910000',
    merged_record_ids: ['910009'],
    snapshot: {},
    status: 'merged',
    merged_by: victim.owner,
  });
  ids['dashboardExport'] = await add('sale.report_export', {
    requested_by: victim.owner,
    report: 'leads',
    query: {},
  });
  return ids;
}

async function seedMeeting(add: Add, victim: Victim): Promise<Ids> {
  const salesDocument = randomUUID();
  const quote = { kind: 'quote', template_key: 'quote', title: 'پیش‌فاکتور', paragraphs: ['بند'] };
  await add(
    'sale.document_version',
    { document_id: salesDocument, version: 1, ...quote, discount_percent: 0 },
    'document_id',
  );
  const meeting = await add('meet.meeting', {
    room_name: 'sweepmeeting00001',
    title: 'جلسه',
    related_type: 'lead',
    related_id: randomUUID(),
    created_by: victim.owner,
    starts_at: new Date(Date.now() + 3_600_000),
    ends_at: new Date(Date.now() + 7_200_000),
  });
  const invitee = await add('meet.invitee', {
    meeting_id: meeting,
    kind: 'customer',
    display_name: 'مهمان',
  });
  return { salesDocument, meeting, invitee };
}

async function seedEval(add: Add, victim: Victim): Promise<Ids> {
  const by = { created_by: victim.owner };
  const suite = { business_unit_id: victim.unit, owner_id: victim.owner };
  const evalSuite = await add('eval.suite', { key: 'sweep', name: 'مجموعه', ...suite });
  const version = { suite_id: evalSuite, number: 1, source: 'manual', case_count: 1 };
  const suiteVersion = await add('eval.suite_version', { ...version, ...by });
  const testCase = await add('eval.test_case', {
    suite_version_id: suiteVersion,
    ordinal: 1,
    key: 'c1',
    category: 'general',
    turns: JSON.stringify([{ role: 'user', content: 'سلام' }]),
    expected: 'پاسخ',
  });
  const rubric = await add('eval.rubric_version', {
    suite_id: evalSuite,
    number: 1,
    rubric: rubricSchema.parse({ judges: {}, checks: {} }),
    ...by,
  });
  const evalRun = await add('eval.run', {
    suite_id: evalSuite,
    suite_version_id: suiteVersion,
    target: { adapter: 'fixture' },
    started_by: victim.owner,
    rubric_version_id: rubric,
  });
  const runItem = await add('eval.run_item', { run_id: evalRun, case_id: testCase, ordinal: 1 });
  return { evalSuite, evalRun, runItem };
}

async function seedAi(add: Add, victim: Victim, evaluation: Ids): Promise<Ids> {
  const prompt = await add('aiml.prompt_version', {
    prompt_key: 'ai.reply',
    version: 1,
    body: 'متن',
    model_ref: 'chat',
    status: 'draft',
    created_by: victim.owner,
  });
  const release = await add('aiml.prompt_release', {
    prompt_key: 'ai.reply',
    candidate_id: prompt,
    suite_id: evaluation['evalSuite'],
    eval_run_id: evaluation['evalRun'],
    stages: [100],
    monitor: {},
    proposed_by: victim.owner,
  });
  const aiAction = await add('aiml.tool_action', {
    id: randomUUID(),
    tool: 'create_task',
    request: { method: 'POST', path: '/tasks', body: {} },
    correlation_id: randomUUID(),
    requested_by: victim.owner,
  });
  const knowledgeDocument = await add('know.document', { title: 'سند', source_type: 'upload' });
  return { ...evaluation, prompt, release, aiAction, knowledgeDocument };
}
