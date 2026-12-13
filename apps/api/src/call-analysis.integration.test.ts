// @integration — T-523 call analysis (PRD CTI-008 / AI-009) on the real AI gateway and the real
// local model (Ollama qwen2.5:7b). For a tenant with `feature.cti.call_analysis` on, the redacted
// transcripts of a complaint call and a thank-you call are read by the registered prompt
// `cti.call_analysis` (none active → the jobs wait, no attempt spent) and the summary, sentiment and
// complaint label are stored with the model and prompt version. A complaint is only a suggestion: no
// case exists until a person with support.case.create opens one (linked to the call both ways,
// audited, once). Reading needs cti.recording.view on the call (403 without; another team sees
// nothing, 404 on a decision). A person's newer transcript version is analysed again and the
// decision is kept.
import { readFile } from 'node:fs/promises';
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ctiRoutes, queueCallAnalyses, runCallAnalysis } from './modules/cti/index.ts';
import { activatePrompt, startAssistStack, type AssistStack } from './test-support/assist.ts';
import {
  pbxConnection,
  transcribedCall,
  type TranscribedCall,
} from './test-support/call-analysis.ts';
import { setting, viewRole } from './test-support/call-transcripts.ts';

disableRyukOnWindows();
type Json = Record<string, unknown>;
const issuer = await createTestIssuer();
const GOLDEN = JSON.parse(
  await readFile(
    new URL('../../../services/eval-service/golden/cti-call-analysis.json', import.meta.url),
    'utf8',
  ),
) as { prompt: { key: string; body: string } };
let stack: AssistStack;
let gateway: { url: string; token: () => Promise<string> };
const people = {} as Record<'supervisor' | 'otherTeam' | 'operator' | 'viewer', TestPerson>;
const calls = {} as Record<'complaint' | 'thanks', TranscribedCall>;
let connection = '';

const COMPLAINT = [
  'اپراتور: سلام، پشتیبانی اینترنت، بفرمایید.',
  'مشتری: سلام. این هفته سه بار اینترنتم قطع شده و هیچ‌کس پیگیری نمی‌کند. خیلی عصبانی‌ام.',
  'اپراتور: عذر می‌خواهم. شمارهٔ اشتراک را می‌فرمایید؟',
  'مشتری: [#]. می‌خواهم شکایت رسمی ثبت کنید و هزینهٔ این ماه را برگردانید.',
  'اپراتور: ثبت شد و همکاران پیگیری می‌کنند.',
];
const THANKS = [
  'اپراتور: سلام، در خدمتم.',
  'مشتری: سلام. فقط می‌خواستم از همکارتان که دیروز مودم را راه انداخت تشکر کنم.',
  'اپراتور: خوشحالیم که راضی هستید.',
  'مشتری: کارش عالی بود، ممنون. روز خوش.',
];

beforeAll(async () => {
  stack = await startAssistStack(issuer, ({ pool, audit, gateway: client }) => {
    gateway = client;
    return [ctiRoutes({ pool, audit })];
  });
  await viewRole(stack.pool, 'analysis_viewer', 'tenant');
  people.operator = await stack.person('cti_operator', 'a');
  people.supervisor = await stack.person('support_supervisor', 'a');
  people.otherTeam = await stack.person('support_supervisor', 'b');
  people.viewer = await stack.person('analysis_viewer', 'a');
  connection = await pbxConnection(stack.pool, stack.tenant);
  const call = (lines: string[]) =>
    transcribedCall(stack.pool, {
      tenant: stack.tenant,
      connection,
      agent: people.operator.id,
      lines,
    });
  calls.complaint = await call(COMPLAINT);
  calls.thanks = await call(THANKS);
  await setting(stack.pool, stack.tenant, 'feature.cti.call_analysis', true);
}, 600_000);

afterAll(async () => stack?.stop(), 120_000);

const run = () => runCallAnalysis({ pool: stack.pool, gateway });
const analysisOf = async (call: TranscribedCall) =>
  (await stack.pool.query<Json>('SELECT * FROM call.analysis WHERE call_id = $1', [call.call]))
    .rows[0] ?? {};
async function send(who: TestPerson, url: string, body?: { payload: object; ifMatch: string }) {
  const reply = await stack.app.inject({
    method: body ? 'POST' : 'GET',
    url: `/api/v1${url}`,
    headers: { ...who.headers, ...(body ? { 'if-match': body.ifMatch } : {}) },
    ...(body ? { payload: body.payload } : {}),
  });
  return { status: reply.statusCode, text: reply.body, json: () => reply.json() as Json };
}
const decide = (who: TestPerson, id: unknown, decision: string, version: unknown) =>
  send(who, `/cti/call-analyses/${String(id)}/decision`, {
    payload: { decision },
    ifMatch: `"${String(version)}"`,
  });
const tickets = async () =>
  (await stack.pool.query<Json>('SELECT id, source, source_ref FROM care.ticket')).rows;
const audits = async (action: string) =>
  (
    await stack.pool.query<{ actor_id: string; changes: Json }>(
      'SELECT actor_id, changes FROM logs.audit_event WHERE action = $1 ORDER BY occurred_at',
      [action],
    )
  ).rows;

describe('T-523 call analysis', () => {
  it('waits without an active prompt, then stores the labels with the model and prompt version', async () => {
    expect(await queueCallAnalyses(stack.pool)).toBe(2);
    expect(await run()).toBe(true);
    for (const call of [calls.complaint, calls.thanks])
      expect(await analysisOf(call)).toMatchObject({ status: 'queued', attempts: 0, error: null });
    expect(await run()).toBe(false);
    await activatePrompt(stack, GOLDEN.prompt.key, GOLDEN.prompt.body);
    await stack.pool.query("UPDATE call.analysis SET lease_until = now() - interval '1 second'");
    expect(await run()).toBe(true);
    expect(await run()).toBe(true);
    const complaint = await analysisOf(calls.complaint);
    const thanks = await analysisOf(calls.thanks);
    console.info(JSON.stringify({ complaint, thanks }));
    expect(complaint).toMatchObject({ status: 'done', complaint: true, sentiment: 'negative' });
    expect(thanks).toMatchObject({ status: 'done', complaint: false });
    expect(thanks['sentiment']).not.toBe('negative');
    expect(String(complaint['summary']).length).toBeGreaterThan(10);
    expect(complaint['ai']).toMatchObject({
      model_version: expect.stringContaining('qwen2.5'),
      prompt_key: 'cti.call_analysis',
      prompt_version: 1,
      truncated: false,
    });
    expect(await audits('cti.call_analysis.created')).toHaveLength(2);
    expect(await tickets()).toEqual([]);
  }, 600_000);

  it('shows the analysis to cti.recording.view on the call only, each read audited', async () => {
    const url = `/cti/call-analyses?call_id=${calls.complaint.call}`;
    expect((await send(people.operator, url)).status).toBe(403);
    expect((await send(people.otherTeam, url)).json()['items']).toEqual([]);
    expect((await send(people.supervisor, '/cti/call-analyses')).status).toBe(400);
    const listed = await send(people.supervisor, url);
    expect(listed.status, listed.text).toBe(200);
    expect(listed.json()['items']).toMatchObject([
      { call_id: calls.complaint.call, status: 'done', complaint: true, prompt_version: 1 },
    ]);
    const reads = await audits('cti.call_analysis.read');
    expect(reads.map((row) => row.actor_id)).toEqual([people.supervisor.id]);
  });

  it('opens a case only when a person with support.case.create confirms, once', async () => {
    const complaint = await analysisOf(calls.complaint);
    const thanks = await analysisOf(calls.thanks);
    const denied = await decide(people.viewer, complaint['id'], 'open_case', complaint['version']);
    expect(denied.status).toBe(403);
    expect((await decide(people.otherTeam, complaint['id'], 'dismiss', 1)).status).toBe(404);
    expect(
      (await decide(people.supervisor, thanks['id'], 'open_case', thanks['version'])).json(),
    ).toMatchObject({ code: 'NO_COMPLAINT' });
    expect((await decide(people.supervisor, complaint['id'], 'open_case', 99)).status).toBe(412);
    expect(await tickets()).toEqual([]);
    const opened = await decide(
      people.supervisor,
      complaint['id'],
      'open_case',
      complaint['version'],
    );
    expect(opened.status, opened.text).toBe(200);
    const caseId = opened.json()['case_id'];
    expect(opened.json()).toMatchObject({
      decision: 'case_opened',
      decided_by: people.supervisor.id,
    });
    expect(await tickets()).toEqual([
      { id: caseId, source: 'phone', source_ref: calls.complaint.call },
    ]);
    const linked = await stack.pool.query(
      'SELECT related_type, related_id FROM call.call WHERE id = $1',
      [calls.complaint.call],
    );
    expect(linked.rows[0]).toEqual({ related_type: 'case', related_id: caseId });
    const again = await decide(
      people.supervisor,
      complaint['id'],
      'open_case',
      opened.json()['version'],
    );
    expect(again.json()).toMatchObject({ code: 'ALREADY_DECIDED' });
    expect(await tickets()).toHaveLength(1);
    const onCase = await send(people.supervisor, `/cti/call-analyses?case_id=${String(caseId)}`);
    expect(onCase.json()['items']).toMatchObject([{ id: complaint['id'], case_id: caseId }]);
    const dismissed = await decide(people.supervisor, thanks['id'], 'dismiss', thanks['version']);
    expect(dismissed.json()).toMatchObject({ decision: 'dismissed', case_id: null });
    expect((await audits('cti.call_analysis.decided')).map((row) => row.changes)).toEqual([
      { decision: 'open_case', case_id: caseId },
      { decision: 'dismiss', case_id: null },
    ]);
  });

  it('hides a case from another team and the feature when it is off; dismissing needs the view', async () => {
    const [opened] = await tickets();
    const onCase = `/cti/call-analyses?case_id=${String(opened?.['id'])}`;
    expect((await send(people.otherTeam, onCase)).json()['items']).toEqual([]);
    const thanks = await analysisOf(calls.thanks);
    expect((await decide(people.operator, thanks['id'], 'dismiss', thanks['version'])).status).toBe(
      403,
    );
    const flag = (on: boolean) =>
      stack.pool.query('UPDATE conf.value SET value = $2 WHERE key = $1 AND tenant_id = $3', [
        'feature.cti.call_analysis',
        JSON.stringify(on),
        stack.tenant,
      ]);
    await flag(false);
    expect((await send(people.supervisor, onCase)).status).toBe(404);
    expect((await decide(people.supervisor, thanks['id'], 'dismiss', 1)).status).toBe(404);
    await flag(true);
  });

  it("gives the case the caller's contact and survey score; two confirmations open one case", async () => {
    const third = await transcribedCall(stack.pool, {
      tenant: stack.tenant,
      connection,
      agent: people.operator.id,
      lines: COMPLAINT,
    });
    await stack.pool.query('UPDATE call.call SET csat = 4 WHERE id = $1', [third.call]);
    await stack.pool.query(
      `INSERT INTO cust.identity
         (tenant_id, crm_contact_id, identity_type, identity_value, confidence, verification, linked_by)
       VALUES ($1, '700000000000000523', 'phone', '+989121234567', 1, 'agent_confirmed', 'test')`,
      [stack.tenant],
    );
    const { rows } = await stack.pool.query<{ id: string; version: number }>(
      `INSERT INTO call.analysis (tenant_id, transcript_id, call_id, transcript_version, status,
         summary, sentiment, complaint, ai)
       VALUES ($1, $2, $3, 1, 'done', 'اینترنت سه بار قطع شد.', 'negative', true, '{}')
       RETURNING id, version::int AS version`,
      [stack.tenant, third.transcript, third.call],
    );
    const [row] = rows;
    const answers = await Promise.all(
      [1, 2].map(() => decide(people.supervisor, row?.id, 'open_case', row?.version)),
    );
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 412]);
    const cases = await stack.pool.query(
      'SELECT crm_contact_id, csat FROM care.ticket WHERE source_ref = $1',
      [third.call],
    );
    expect(cases.rows).toEqual([{ crm_contact_id: '700000000000000523', csat: 4 }]);
    const call = await stack.pool.query('SELECT identity_id FROM call.call WHERE id = $1', [
      third.call,
    ]);
    expect(call.rows[0]?.identity_id).not.toBeNull();
  });

  it("analyses a person's newer transcript version again and keeps the decision", async () => {
    await stack.pool.query(
      `INSERT INTO call.transcript_version (tenant_id, transcript_id, number, segments, origin, created_by)
       SELECT tenant_id, transcript_id, 2, segments, 'person', $2 FROM call.transcript_version
        WHERE transcript_id = $1 AND number = 1`,
      [calls.complaint.transcript, people.supervisor.id],
    );
    await stack.pool.query(
      "UPDATE call.transcript SET current_version = 2, status = 'reviewed' WHERE id = $1",
      [calls.complaint.transcript],
    );
    expect(await queueCallAnalyses(stack.pool)).toBe(1);
    expect(await analysisOf(calls.complaint)).toMatchObject({
      status: 'queued',
      transcript_version: 2,
      decision: 'case_opened',
    });
    expect(await run()).toBe(true);
    expect(await analysisOf(calls.complaint)).toMatchObject({
      status: 'done',
      transcript_version: 2,
      decision: 'case_opened',
    });
  }, 600_000);
});
