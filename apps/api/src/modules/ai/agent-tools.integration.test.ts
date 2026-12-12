// @integration — agent tools (T-308, AI-007) on migrated PostgreSQL, the real AI gateway and real
// Ollama (stack in test-support/assist.ts) with the support and tasks routes as tool targets:
// a proposed create_case creates nothing until confirmed, then exactly one case (double confirm);
// a principal without the tool's permission is refused with a reason; reject and ownership rules.
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  activatePrompt,
  postAs,
  startAssistStack,
  type AssistStack,
} from '../../test-support/assist.ts';
import { supportRoutes } from '../support/index.ts';
import { tasksRoutes } from '../tasks/index.ts';

disableRyukOnWindows();
const AGENT_PROMPT =
  'تو دستیار کارشناس پشتیبانی هستی. اگر کاربر خواست چیزی ثبت شود، ابزار مناسب را با عنوان کوتاه ' +
  'فارسی صدا بزن؛ وگرنه کوتاه و به فارسی پاسخ بده.';
const CASE_REQUEST =
  'مشتری از خرابی دستگاهش شکایت دارد؛ برایش یک پرونده شکایت با اولویت بالا ثبت کن.';
const issuer = await createTestIssuer();
let stack: AssistStack;
const people: Record<'agent' | 'other' | 'aiAdmin' | 'viewer', TestPerson> = {} as never;
let boardId: string;
const noEngine = { complete: () => Promise.reject(new Error('no BPM engine in this test')) };

interface Action {
  id: string;
  tool: string;
  status: string;
  request: { path: string; body: Record<string, unknown> };
  result_status: number | null;
  result: { id?: string } | null;
}
type AgentAnswer =
  | { kind: 'action'; action: Action; trace_id: string }
  | { kind: 'refused'; reason: string; tool: string | null; trace_id: string }
  | { kind: 'reply'; text: string; trace_id: string };

beforeAll(async () => {
  stack = await startAssistStack(issuer, ({ pool, audit }) => [
    supportRoutes({ pool, audit }),
    tasksRoutes({ pool, audit, engine: noEngine }),
  ]);
  people.agent = await stack.person('support_agent', 'a');
  people.other = await stack.person('support_agent', 'a');
  people.aiAdmin = await stack.person('ai_admin', 'a');
  people.viewer = await stack.person('viewer', 'a');
  await activatePrompt(stack, 'ai.agent', AGENT_PROMPT);
  const { rows } = await stack.pool.query<{ id: string }>(
    "INSERT INTO task.board (tenant_id, key, name, owner_team) VALUES ($1, 'ops', 'عملیات', $2) RETURNING id",
    [stack.tenant, stack.teams.a],
  );
  await stack.pool.query(
    "INSERT INTO task.board_column (board_id, key, name, position) VALUES ($1, 'todo', 'انجام', 0)",
    [rows[0]?.id],
  );
  boardId = rows[0]?.id ?? '';
}, 600_000);

afterAll(async () => stack?.stop(), 120_000);

const post = (url: string, person: TestPerson, payload: object = {}) =>
  postAs(stack)(url, person, payload);
const ask = async (person: TestPerson, message: string, context: object = {}) => {
  const response = await post('/ai/agent', person, { message, context });
  expect(response.statusCode).toBe(200);
  return response.json<AgentAnswer>();
};
const casesFrom = async (actionId: string) =>
  Number(
    (
      await stack.pool.query<{ n: string }>(
        'SELECT count(*) AS n FROM care.ticket WHERE tenant_id = $1 AND source_ref = $2',
        [stack.tenant, `ai_action:${actionId}`],
      )
    ).rows[0]?.n,
  );
const pendingAction = async (person: TestPerson, message: string, context: object = {}) => {
  const answer = await ask(person, message, context);
  if (answer.kind !== 'action')
    throw new Error(`expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};

it('create_case: pending until confirmed, then one case even when confirmed twice', async () => {
  const action = await pendingAction(people.agent, CASE_REQUEST);
  console.info(`proposed: ${JSON.stringify(action.request)}`);
  expect(action).toMatchObject({ tool: 'create_case', status: 'pending', result_status: null });
  expect(action.request.path).toBe('/cases');
  expect(await casesFrom(action.id)).toBe(0);

  const [first, second] = await Promise.all([
    post(`/ai/actions/${action.id}/confirm`, people.agent),
    post(`/ai/actions/${action.id}/confirm`, people.agent),
  ]);
  expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
  const third = await post(`/ai/actions/${action.id}/confirm`, people.agent);
  const done = third.json<Action>();
  expect(done).toMatchObject({ status: 'done', result_status: 201 });
  expect(await casesFrom(action.id)).toBe(1);
  const { rows } = await stack.pool.query<{ assignee_id: string; source: string }>(
    'SELECT assignee_id, source FROM care.ticket WHERE id = $1',
    [done.result?.id],
  );
  expect(rows[0]).toEqual({ assignee_id: people.agent.id, source: 'api' });
  const audit = await stack.pool.query<{ action: string; outcome: string }>(
    `SELECT action, outcome FROM logs.audit_event WHERE entity_id = $1 ORDER BY seq`,
    [action.id],
  );
  expect(audit.rows).toEqual([
    { action: 'ai.tool.propose', outcome: 'success' },
    { action: 'ai.tool.execute', outcome: 'success' },
  ]);
}, 300_000);

it('principal without support.case.create → tool refused with reason, nothing stored', async () => {
  const answer = await ask(people.aiAdmin, CASE_REQUEST);
  expect(answer).toMatchObject({
    kind: 'refused',
    reason: 'AI_TOOL_FORBIDDEN',
    tool: 'create_case',
  });
  const stored = await stack.pool.query(
    'SELECT 1 FROM aiml.tool_action WHERE tenant_id = $1 AND requested_by = $2',
    [stack.tenant, people.aiAdmin.id],
  );
  expect(stored.rowCount).toBe(0);
  const audit = await stack.pool.query<{ outcome: string; changes: object }>(
    "SELECT outcome, changes FROM logs.audit_event WHERE action = 'ai.tool.propose' AND actor_id = $1",
    [people.aiAdmin.id],
  );
  expect(audit.rows).toEqual([
    { outcome: 'denied', changes: { tool: 'create_case', tool_refusal: 'ai_tool_forbidden' } },
  ]);
}, 300_000);

it('rejected action is never run; only its requester sees it; no ai.tool.execute → 403', async () => {
  const action = await pendingAction(people.agent, CASE_REQUEST);
  expect((await post(`/ai/actions/${action.id}/confirm`, people.other)).statusCode).toBe(404);
  expect((await post(`/ai/actions/${action.id}/reject`, people.agent)).json<Action>().status).toBe(
    'rejected',
  );
  const late = await post(`/ai/actions/${action.id}/confirm`, people.agent);
  expect(late.statusCode).toBe(409);
  expect(late.json<{ code: string }>().code).toBe('AI_ACTION_REJECTED');
  expect(await casesFrom(action.id)).toBe(0);
  expect((await post('/ai/agent', people.viewer, { message: CASE_REQUEST })).statusCode).toBe(403);
}, 300_000);

it('create_task with a board in context → confirmed card on that board through POST /tasks', async () => {
  const action = await pendingAction(
    people.agent,
    // No date words: the tool takes only title/description, and a date invites a due argument.
    'یک کار برای پیگیری تلفنی این مشتری ثبت کن.',
    { board_id: boardId },
  );
  expect(action).toMatchObject({ tool: 'create_task', status: 'pending' });
  const done = (await post(`/ai/actions/${action.id}/confirm`, people.agent)).json<Action>();
  expect(done).toMatchObject({ status: 'done', result_status: 201 });
  const { rows } = await stack.pool.query<{ assignee_id: string; team_id: string }>(
    'SELECT assignee_id, team_id FROM task.task WHERE id = $1',
    [done.result?.id],
  );
  expect(rows[0]).toEqual({ assignee_id: people.agent.id, team_id: stack.teams.a });
}, 300_000);
