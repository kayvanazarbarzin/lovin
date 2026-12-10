// @integration — E2E-04 acceptance (T-407, PRD BPM-AI-CHANGE-01): a candidate `ai.reply` prompt
// version is proposed → its golden-set run (local_chat with that exact version, the real eval runner
// and gate against the suite's approved baseline; the process waits until the run has finished) →
// the AI owner approves on the board (the author may not) → 10 % of the conversations, then 100 %
// (the candidate becomes the active version) → released after a clean monitoring window. A second
// release meets a seeded guardrail breach while monitoring and is rolled back to the version active
// before, with audit + `ai.prompt.changed.v1` / `ai.release.changed.v1`; a third is rolled back by
// hand. Real engines: migrated DB, Flowable 7.2 + BPM-AI-CHANGE-01, service tasks run as apps/worker
// runs them. The ids and rows of the run go to test-results/e2e-04-evidence.json for
// docs/acceptance-evidence/E2E-04.md.
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { JobNotReady } from '@lavin/workflow-facade';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bucketOf, stagedVersion } from './modules/ai/index.ts';
import * as rows from './test-support/release-rows.ts';
import { releaseApi, startReleaseStack, type ReleaseStack } from './test-support/release.ts';

disableRyukOnWindows();
type Json = Record<string, unknown>;
type Api = ReturnType<typeof releaseApi>;

let t: ReleaseStack;
let call: Api['call'];
let post: Api['post'];
let openCard: Api['openCard'];
let move: Api['move'];
let suiteId = '';
const versions = { v1: '', v2: '', v3: '', v4: '' };
const releases = { first: '', breach: '', manual: '' };
const evidence: Json = {};
const TIMEOUT = 240_000;
const CASES = ['c1', 'c2', 'c3', 'c4'].map((key) => ({
  key,
  category: 'support',
  turns: [{ role: 'user', content: `پرسش ${key}` }],
  expected: 'پاسخ کوتاه',
}));
const FIXTURE = {
  adapter: 'fixture',
  answers: Object.fromEntries(CASES.map((item) => [item.key, { text: `پاسخ ${item.key}` }])),
};

const release = async (id: string) =>
  (await call(t.people.author, { method: 'GET', url: `/ai/releases/${id}` })).body;
const addVersion = (version: number, status: 'active' | 'candidate') =>
  rows.addVersion(t, { version, status, createdBy: t.people.author.id });
const statusOf = (id: string) => rows.statusOf(t, id);
const auditOf = (id: string) => rows.auditOf(t, id);
const eventsOf = (id: string) => rows.eventsOf(t, id);

/** The suite (4 cases, Expectation judge, gate min 4) and its baseline: a run the owner approved. */
async function seedSuite() {
  const { author, owner } = t.people;
  const suite = await post(author, '/eval/suites', {
    key: 'release',
    name: 'انتشار',
    business_unit_id: t.unit,
  });
  suiteId = String(suite.body['id']);
  const cases = await post(author, `/eval/suites/${suiteId}/versions`, { cases: CASES }, '"1"');
  expect(cases.status).toBe(201);
  const rubric = { judges: { expectation: {} }, checks: {}, gate: { min_cases: 4 } };
  expect((await post(author, `/eval/suites/${suiteId}/rubrics`, { rubric })).status).toBe(201);
  const run = await post(author, '/eval/runs', { suite_id: suiteId, target: FIXTURE });
  expect(run.status).toBe(202);
  await t.drain();
  const baseline = await post(owner, `/eval/suites/${suiteId}/baseline`, {
    run_id: run.body['id'],
    note: 'خط پایه',
  });
  expect(baseline.status).toBe(201);
}

async function propose(candidate: string, stages: number[], monitor: Json) {
  const body = { prompt_version_id: candidate, suite_id: suiteId, stages, monitor };
  const reply = await post(t.people.author, '/ai/releases', body);
  expect(reply.status).toBe(202);
  await t.settle();
  return String(reply.body['id']);
}

/** The run, the gate (process step), then the owner's approval on the board. */
async function evaluateAndApprove(id: string) {
  await t.drain();
  expect(await t.runJob('ai.release.evaluate')).toEqual({ eval_passed: true });
  const card = await openCard(t.people.owner, id, 'تأیید مالک AI');
  expect((await move(t.people.owner, card, 'approved')).status).toBe(200);
  expect(await release(id)).toMatchObject({ status: 'approved', approved_by: t.people.owner.id });
}

beforeAll(async () => {
  t = await startReleaseStack();
  ({ call, post, openCard, move } = releaseApi(t));
  versions.v1 = await addVersion(1, 'active');
  versions.v2 = await addVersion(2, 'candidate');
  await seedSuite();
}, 600_000);

afterAll(async () => {
  await mkdir('test-results', { recursive: true });
  await writeFile('test-results/e2e-04-evidence.json', JSON.stringify(evidence, null, 1));
  await t?.stop();
}, 120_000);

describe('E2E-04: staged AI change with monitoring and rollback', () => {
  it(
    '1. a change runs the golden set and the process waits for the run before the gate',
    async () => {
      const refused = await post(t.people.author, '/ai/releases', {
        prompt_version_id: versions.v1,
        suite_id: suiteId,
      });
      expect(refused).toMatchObject({ status: 409, body: { code: 'PROMPT_NOT_CANDIDATE' } });
      const monitor = { window_seconds: 3, min_answers: 2, max_flag_rate: 0.2 };
      releases.first = await propose(versions.v2, [10, 100], monitor);
      const proposed = await release(releases.first);
      expect(proposed).toMatchObject({ status: 'evaluating', share: 0, previous_id: versions.v1 });
      const again = await post(t.people.author, '/ai/releases', {
        prompt_version_id: versions.v2,
        suite_id: suiteId,
      });
      expect(again).toMatchObject({ status: 409, body: { code: 'RELEASE_OPEN' } });
      let [job] = await t.acquire('ai.release.evaluate', 'PT1S');
      for (let tries = 0; !job && tries < 60; tries++) {
        await new Promise((done) => setTimeout(done, 500));
        [job] = await t.acquire('ai.release.evaluate', 'PT1S');
      }
      if (!job) throw new Error('no evaluate job');
      await expect(t.handlers['ai.release.evaluate'](job)).rejects.toBeInstanceOf(JobNotReady);
      await t.drain();
      expect(await t.runJob('ai.release.evaluate')).toEqual({ eval_passed: true });
      expect(await release(releases.first)).toMatchObject({ status: 'awaiting_approval' });
      const run = await call(t.people.author, {
        method: 'GET',
        url: `/eval/runs/${String(proposed['eval_run_id'])}`,
      });
      expect(run.body).toMatchObject({ status: 'completed' });
      evidence['first'] = { release: releases.first, eval_run: proposed['eval_run_id'] };
    },
    TIMEOUT,
  );

  it(
    '2. waits for the AI owner: the author may not approve, the owner does',
    async () => {
      const card = await openCard(t.people.author, releases.first, 'تأیید مالک AI');
      const own = await move(t.people.author, card, 'approved');
      expect(own.status).toBe(409);
      expect(JSON.stringify(own.body)).toContain('approver_is_author');
      const fresh = await openCard(t.people.owner, releases.first, 'تأیید مالک AI');
      expect((await move(t.people.owner, fresh, 'approved')).status).toBe(200);
      expect(await release(releases.first)).toMatchObject({
        status: 'approved',
        approved_by: t.people.owner.id,
      });
    },
    TIMEOUT,
  );

  it(
    '3. goes to 10 %: a tenth of the conversations get the candidate, the active one stays',
    async () => {
      const staged = await t.runJob('ai.release.stage');
      expect(typeof staged['monitorUntil']).toBe('string');
      expect(await release(releases.first)).toMatchObject({
        status: 'staged',
        share: 10,
        stage: 1,
      });
      expect([await statusOf(versions.v1), await statusOf(versions.v2)]).toEqual([
        'active',
        'candidate',
      ]);
      const keys = Array.from({ length: 200 }, () => randomUUID());
      let picked = 0;
      for (const routingKey of keys) {
        const version = await stagedVersion(t.pool, {
          tenantId: t.tenant,
          key: 'ai.reply',
          routingKey,
          teamIds: [],
        });
        expect(version).toBe(bucketOf(routingKey) < 10 ? versions.v2 : undefined);
        if (version) picked++;
      }
      expect(picked).toBeGreaterThan(5);
      expect(picked).toBeLessThan(45);
      evidence['ten_percent'] = { keys: keys.length, candidate: picked };
      await rows.seedTraces(t, versions.v2, [[], [], ['injection_check_unavailable']]);
    },
    TIMEOUT,
  );

  it(
    '4. after a clean window it goes to 100 % (the candidate is active), then is released',
    async () => {
      expect(await t.runJob('ai.release.check')).toEqual({ next: 'stage' });
      await t.runJob('ai.release.stage');
      expect(await release(releases.first)).toMatchObject({
        status: 'staged',
        share: 100,
        stage: 2,
      });
      expect([await statusOf(versions.v1), await statusOf(versions.v2)]).toEqual([
        'retired',
        'active',
      ]);
      const activated = (await auditOf(versions.v2)).find(
        (row) => row.action === 'ai.prompt.activate',
      );
      expect(activated?.changes).toMatchObject({ status: 'active', release_id: releases.first });
      await rows.seedTraces(t, versions.v2, [[], []]);
      expect(await t.runJob('ai.release.check')).toEqual({ next: 'release' });
      const released = await release(releases.first);
      expect(released).toMatchObject({ status: 'released', share: 100 });
      evidence['first'] = { ...(evidence['first'] as Json), last_check: released['last_check'] };
    },
    TIMEOUT,
  );

  it(
    '5. a seeded breach while monitoring rolls back to the version active before',
    async () => {
      versions.v3 = await addVersion(3, 'candidate');
      const monitor = { window_seconds: 3, min_answers: 4, max_flag_rate: 0.2 };
      releases.breach = await propose(versions.v3, [100], monitor);
      await evaluateAndApprove(releases.breach);
      await t.runJob('ai.release.stage');
      expect([await statusOf(versions.v2), await statusOf(versions.v3)]).toEqual([
        'retired',
        'active',
      ]);
      await rows.seedTraces(t, versions.v3, [['policy_filtered'], ['pii_masked'], [], []]);
      expect(await t.runJob('ai.release.check')).toEqual({ next: 'rollback' });
      await t.runJob('ai.release.rollback');
      await t.settle();
      const rolled = await release(releases.breach);
      expect(rolled).toMatchObject({ status: 'rolled_back', share: 0, reason: 'flag_rate: 2/4' });
      expect([await statusOf(versions.v2), await statusOf(versions.v3)]).toEqual([
        'active',
        'rolled_back',
      ]);
      const restored = await auditOf(versions.v2);
      expect(restored.at(-1)).toMatchObject({
        action: 'ai.prompt.rollback',
        actor_type: 'system',
        changes: expect.objectContaining({ status: 'active', release_id: releases.breach }),
      });
      const promptEvents = await eventsOf(versions.v2);
      expect(promptEvents.at(-1)).toMatchObject({
        event_type: 'ai.prompt.changed.v1',
        payload: { status: 'active', previous_version: 3 },
      });
      const releaseAudit = (await auditOf(releases.breach)).map((row) => row.action);
      expect(releaseAudit).toEqual(
        expect.arrayContaining(['ai.release.check', 'ai.release.rollback']),
      );
      const releaseEvents = await eventsOf(releases.breach);
      expect(releaseEvents.at(-1)).toMatchObject({
        event_type: 'ai.release.changed.v1',
        payload: { status: 'rolled_back', share: 0 },
      });
      evidence['breach'] = {
        release: releases.breach,
        last_check: rolled['last_check'],
        audit: releaseAudit,
        prompt_audit: restored.at(-1),
        prompt_event: promptEvents.at(-1),
      };
    },
    TIMEOUT,
  );

  it(
    '6. the AI owner rolls back by hand during monitoring (a reason is required)',
    async () => {
      versions.v4 = await addVersion(4, 'candidate');
      const monitor = { window_seconds: 600, min_answers: 1 };
      releases.manual = await propose(versions.v4, [10, 100], monitor);
      await evaluateAndApprove(releases.manual);
      await t.runJob('ai.release.stage');
      const card = await openCard(t.people.owner, releases.manual, 'پایش انتشار');
      expect((await move(t.people.owner, card, 'rolled_back')).status).toBe(422);
      const reason = { reason: 'شکایت مشتریان از لحن پاسخ‌ها' };
      expect((await move(t.people.owner, card, 'rolled_back', reason)).status).toBe(200);
      await t.runJob('ai.release.rollback');
      expect(await release(releases.manual)).toMatchObject({
        status: 'rolled_back',
        share: 0,
        reason: reason.reason,
      });
      expect([await statusOf(versions.v2), await statusOf(versions.v4)]).toEqual([
        'active',
        'candidate',
      ]);
      evidence['manual'] = { release: releases.manual, audit: await auditOf(releases.manual) };
    },
    TIMEOUT,
  );

  it('7. releases are proposed and seen only by AI admins of the tenant', async () => {
    const { brandApprover, stranger } = t.outsiders;
    const body = { prompt_version_id: versions.v4, suite_id: suiteId };
    expect((await post(brandApprover, '/ai/releases', body)).status).toBe(403);
    expect((await post(stranger, '/ai/releases', body)).status).toBe(404);
    const list = (who: TestPerson) => call(who, { method: 'GET', url: '/ai/releases' });
    expect((await list(t.people.author)).body).toHaveLength(3);
    for (const who of [brandApprover, stranger]) {
      expect(await list(who)).toMatchObject({ status: 200, body: [] });
      const one = await call(who, { method: 'GET', url: `/ai/releases/${releases.first}` });
      expect(one.status).toBe(404);
    }
  });
});
