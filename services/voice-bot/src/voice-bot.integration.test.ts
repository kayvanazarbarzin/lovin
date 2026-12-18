// @integration — the bot's call path on the test PBX (T-532, T-558, T-559, ADR-014): SIPp calls
// extension 6000, Asterisk streams the call to the bot over AudioSocket, and the bot asks the AI
// gateway (in this process, on a migrated database) whether it may answer. A refused call (flag
// off, no bot minutes) goes to agent 101 at once, without a word and without STT. An allowed call
// plays the tenant's consent text first, hears the caller and hands off on request, also when the
// phone stops RTP after speaking (DTX); the gateway stores the call's length. Every hand-off goes
// to the API as the bot's service principal and cti-gateway (in this process) redirects the call
// to the tenant's target, agent 101, which rings once; the bot has no PBX account, and a second
// request for the call is refused. STT, the model and TTS are stand-ins here; poc.integration runs
// the real ones. The test PBX (Asterisk 20.9) passes no DTMF to AudioSocket. Behind the voice edge
// (Asterisk 20.15, T-561) the test PBX plays a PBX without AudioSocket: its extension 7000 goes over a
// SIP trunk to the edge (the edge tenant's CTI connection); key 0 reaches the bot as a DTMF frame,
// and key 0 or «اپراتور» hands off: the edge dials the tenant's target back over the trunk. A
// hand-off the API cannot place sends the caller to the edge's fallback number instead. The data
// tools (T-560) go to the API as the bot: the caller (matched by number) hears the status of their
// own case only, a case or a callback is made on «بله» and nothing on «نه», each audited; behind the
// edge, a tenant that does not know the caller tells nothing and hands off.
import { mkdtempSync, rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Action,
  apiHandoff,
  apiTools,
  type BotTools,
  gatewayCalls,
  type HandoffRequest,
  startVoiceBot,
  type TurnReport,
  type VoiceBot,
} from './index.ts';
import { startTestCti, type TestCti } from './test-support/cti.ts';
import { CONTACTS, madeFor, refusals, seedCustomer, spoken } from './test-support/customers.ts';
import { startVoiceEdge, type VoiceEdge } from './test-support/edge.ts';
import { startTestGateway, type TestGateway } from './test-support/gateway.ts';
import { agentInvites, placeCall, startBotPbx, waitFor, type BotPbx } from './test-support/pbx.ts';
import { tone } from './test-support/rtp.ts';

disableRyukOnWindows();
const REPO = resolve(import.meta.dirname, '../../..');
const CONSENT = 'این تماس را دستیار خودکار پاسخ می‌دهد؛ برای صحبت با کارشناس بگویید اپراتور.';
const sttJobs = mkdtempSync(join(tmpdir(), 'lavin-stt-'));
const tenants = { on: '', off: '', noMinutes: '', edge: '' };
let current = '';
let gateway: TestGateway;
let bot: VoiceBot;
let pbx: BotPbx;
let edge: VoiceEdge;
let cti: TestCti;
let customer: Awaited<ReturnType<typeof seedCustomer>>;
/** The caller's words, turn by turn, and the model's actions; then «اپراتور» and a hand-off. */
const script = { transcripts: [] as string[], actions: [] as Action[] };
const heard = {
  handoffs: [] as HandoffRequest[],
  turns: [] as TurnReport[],
  said: [] as { text: string; speaker: string | undefined }[],
  transcribed: 0,
};

beforeAll(async () => {
  gateway = await startTestGateway(REPO, sttJobs);
  tenants.on = await gateway.addTenant({
    flag: true,
    botMinutes: 10,
    sttMinutes: 10,
    voice: { consent_text: CONSENT, handoff_extension: '101' },
  });
  const target = { handoff_extension: '101' };
  tenants.off = await gateway.addTenant({ flag: false, botMinutes: 10, sttMinutes: 10, voice: target });
  tenants.noMinutes = await gateway.addTenant({ flag: true, botMinutes: 0, sttMinutes: 10, voice: target });
  // The edge's hand-off target is the test PBX's queue stand-in, dialled back over the trunk.
  const queue = { consent_text: CONSENT, handoff_extension: '7100' };
  tenants.edge = await gateway.addTenant({ flag: true, botMinutes: 10, sttMinutes: 10, voice: queue });
  customer = await seedCustomer(gateway.pool, tenants.on);
  bot = await startVoiceBot({
    speech: {
      transcribe: async () => {
        heard.transcribed += 1;
        return script.transcripts.shift() ?? 'اپراتور';
      },
      reply: async function* () {
        yield { action: script.actions.shift() ?? 'handoff' };
      },
      synthesize: async (text, voice) => {
        heard.said.push({ text, speaker: voice.speaker });
        return tone(300);
      },
    },
    calls: gatewayCalls({ baseUrl: gateway.baseUrl, token: () => gateway.token(current) }),
    tools: {
      caseStatus: (channel) => tools().caseStatus(channel),
      createCase: (channel, subject) => tools().createCase(channel, subject),
      callback: (channel, lines) => tools().callback(channel, lines),
    },
    handoff: async (request) => {
      heard.handoffs.push(request);
      return handOff(request);
    },
    onTurn: (report) => heard.turns.push(report),
  });
  pbx = await startBotPbx(bot.port);
  edge = await startVoiceEdge(pbx, bot.port);
  const onPbx = [tenants.on, tenants.off, tenants.noMinutes].map((tenantId) => ({ tenantId, pbx }));
  cti = await startTestCti(gateway, [...onPbx, { tenantId: tenants.edge, pbx: edge }]);
  await waitFor(() => (cti.running() === 4 ? true : undefined), 30_000);
}, 600_000);

afterAll(async () => {
  await cti?.stop();
  await edge?.stop();
  await pbx?.stop();
  await bot?.close();
  await gateway?.stop();
  rmSync(sttJobs, { recursive: true, force: true });
});

/** The production path: the API as the bot's service principal, then cti-gateway's redirect. */
const asBot = () => ({ baseUrl: cti.baseUrl, token: () => gateway.token(current) });
const handOff = (request: HandoffRequest) => apiHandoff(asBot())(request);
const tools = (): BotTools => apiTools(asBot());

/** One caller for `tenant`: waits for the hand-off and for agent 101's phone to ring once more,
 * and only once. */
async function callAs(tenant: keyof typeof tenants, call: Parameters<typeof placeCall>[1]) {
  current = tenants[tenant];
  Object.assign(heard, { handoffs: [], turns: [], said: [], transcribed: 0 });
  const invites = await agentInvites(pbx);
  await placeCall(pbx, call);
  const handoff = await waitFor(() => heard.handoffs[0], 60_000);
  await waitFor(async () => ((await agentInvites(pbx)) === invites + 1 ? true : undefined), 15_000);
  await sleep(2_000);
  expect(await agentInvites(pbx)).toBe(invites + 1);
  return handoff;
}

const handoffRows = async (tenantId: string) =>
  (
    await gateway.pool.query<{ reason: string; status: string; turns: unknown }>(
      'SELECT reason, status, turns FROM call.handoff_request WHERE tenant_id = $1 ORDER BY requested_at',
      [tenantId],
    )
  ).rows;

const speaks = (name: string, after = 10_000, turns = 1) => ({
  name,
  audio: { speech: tone(1_200) },
  steps: [
    { pauseMs: 1_500 },
    ...Array.from({ length: turns - 1 }, () => [{ play: 'speech' }, { pauseMs: 3_000 }]).flat(),
    { play: 'speech' },
    { pauseMs: after },
  ],
});

const callRows = async (tenantId: string) =>
  (await gateway.pool.query<{ seconds: number | null }>('SELECT seconds FROM aiml.voice_call WHERE tenant_id = $1', [tenantId]))
    .rows;

describe('voice bot on the test PBX', () => {
  it('hands a call to a person at once, without a word or STT, while the flag is off', async () => {
    const handoff = await callAs('off', speaks('off'));
    expect(handoff).toMatchObject({ reason: 'refused', lines: [] });
    expect({ said: heard.said, transcribed: heard.transcribed }).toEqual({ said: [], transcribed: 0 });
    expect(await callRows(tenants.off)).toEqual([]);
    expect(await handoffRows(tenants.off)).toEqual([{ reason: 'refused', status: 'sent', turns: [] }]);
  });

  it('does the same when the tenant has no bot minutes', async () => {
    const handoff = await callAs('noMinutes', speaks('broke'));
    expect(handoff).toMatchObject({ reason: 'refused', lines: [] });
    expect({ said: heard.said, transcribed: heard.transcribed }).toEqual({ said: [], transcribed: 0 });
    expect(await callRows(tenants.noMinutes)).toEqual([]);
  });

  it('plays the consent text from settings first, hears the caller and hands off on request', async () => {
    const handoff = await callAs('on', speaks('asks', 30_000));
    expect(heard.said[0]).toEqual({ text: CONSENT, speaker: 'fleurs' });
    expect(handoff.reason).toBe('handoff');
    expect(handoff.uniqueId).toMatch(/^\d{10}\.\d+$/);
    expect(handoff.lines).toEqual([{ role: 'user', content: 'اپراتور' }]);
    expect(heard.turns[0]).toMatchObject({ turn: 1, transcript: 'اپراتور', action: 'handoff' });
    expect(await handoffRows(tenants.on)).toEqual([
      { reason: 'handoff', status: 'sent', turns: [{ role: 'caller', text: 'اپراتور' }] },
    ]);
    await expect(handOff(handoff)).rejects.toThrow('409 HANDOFF_EXISTS');
    const [row] = await waitFor(async () => {
      const rows = await callRows(tenants.on);
      return rows[0]?.seconds === null ? undefined : rows;
    }, 10_000);
    expect(row?.seconds).toBeGreaterThan(0);
  });

  it('ends the turn when the phone sends no RTP after the caller speaks (DTX)', async () => {
    const handoff = await callAs('on', { ...speaks('dtx', 30_000), dtx: true });
    expect(handoff.reason).toBe('handoff');
    expect(heard.transcribed).toBe(1);
    // The bot's gap timer: 400 ms after the last frame, well inside the 2 s the task allows.
    expect(heard.turns[0]?.sttMs).toBeGreaterThan(300);
    expect(heard.turns[0]?.sttMs).toBeLessThan(2_000);
  });
});

describe('voice bot behind the voice edge (a PBX without AudioSocket)', () => {
  it('hands off on key 0, which reaches the bot as an AudioSocket DTMF frame', async () => {
    const call = { name: 'key0', audio: {}, steps: [{ pauseMs: 3_000 }, { dtmf: '0' }, { pauseMs: 20_000 }], extension: '7000' };
    const handoff = await callAs('edge', call);
    expect(handoff.reason).toBe('dtmf');
    expect(handoff.uniqueId).toMatch(/^\d{10}\.\d+$/);
    expect(heard.transcribed).toBe(0);
    expect(await handoffRows(tenants.edge)).toEqual([{ reason: 'dtmf', status: 'sent', turns: [] }]);
  });

  it('hands off on «اپراتور» the same way', async () => {
    const handoff = await callAs('edge', { ...speaks('edge-asks', 30_000), extension: '7000' });
    expect(handoff.reason).toBe('handoff');
    expect(await handoffRows(tenants.edge)).toContainEqual({
      reason: 'handoff',
      status: 'sent',
      turns: [{ role: 'caller', text: 'اپراتور' }],
    });
  });

  it('sends the caller to the PBX fallback number when the hand-off cannot be placed', async () => {
    // Asked as a tenant without a connection to the edge, the API knows no such call (404): the bot
    // lets go, and the edge dials its fallback number back over the trunk.
    const handoff = await callAs('off', { ...speaks('edge-lost'), extension: '7000' });
    expect(handoff.reason).toBe('refused');
  });
});

describe('voice bot data tools on the test PBX (T-560)', () => {
  const MORE = 'کار دیگری هست که برایتان انجام دهم؟';
  const bot = (handoff: HandoffRequest) => ({ tenantId: tenants.on, channel: handoff.uniqueId ?? '' });

  it("tells the caller's own case only, then opens a case on «بله», each audited", async () => {
    const subject = 'بسته‌ام دیر رسید و می‌خواهم شکایت کنم';
    Object.assign(script, { transcripts: ['پرونده من به کجا رسید؟', subject, 'بله'], actions: ['case_status', 'create_case'] });
    const handoff = await callAs('on', speaks('tools-case', 30_000, 4));
    expect(handoff.reason).toBe('handoff');
    const said = heard.said.map(({ text }) => text);
    expect(said).toContain(`پرونده شماره ${spoken(customer.own)} شما: در حال بررسی. ${MORE}`);
    expect(said.join(' ')).not.toContain(spoken(customer.other));
    const made = await madeFor(gateway.pool, bot(handoff));
    expect(made.cases).toEqual([
      { number: expect.any(String), crm_contact_id: CONTACTS.caller, title: `شکایت تلفنی (دستیار صوتی): ${subject}` },
    ]);
    expect(said).toContain(`پرونده شما با شماره ${spoken(Number(made.cases[0]?.number))} ثبت شد. ${MORE}`);
    expect(made.audit).toEqual(['support.case.view', 'support.case.create']);
  });

  it('makes nothing on «نه» after the read-back, and a callback task on «بله»', async () => {
    const asks = 'لطفاً با من تماس بگیرید';
    Object.assign(script, { transcripts: [asks, 'نه', asks, 'بله'], actions: ['callback', 'callback'] });
    const handoff = await callAs('on', speaks('tools-callback', 30_000, 5));
    expect(handoff.reason).toBe('handoff');
    const said = heard.said.map(({ text }) => text);
    expect(said).toContain(`باشد، چیزی ثبت نکردم. ${MORE}`);
    expect(said).toContain(`درخواست تماس برگشتی شما ثبت شد؛ همکاران ما با شما تماس می‌گیرند. ${MORE}`);
    const made = await madeFor(gateway.pool, bot(handoff));
    expect(made.cases).toEqual([]);
    expect(made.tasks).toHaveLength(1);
    expect(made.tasks[0]?.related_id).toBe(CONTACTS.caller);
    expect(made.tasks[0]?.description.split('\n').filter((line) => line.endsWith(': بله'))).toHaveLength(1);
    expect(made.audit).toEqual(['tasks.task.create']);
  });

  it("behind the edge, a tenant that does not know the caller tells nothing and hands off", async () => {
    Object.assign(script, { transcripts: ['پرونده‌ام چه شد؟'], actions: ['case_status'] });
    const handoff = await callAs('edge', { ...speaks('tools-edge', 30_000), extension: '7000' });
    expect(handoff.reason).toBe('case_status');
    expect(heard.said.map(({ text }) => text).join(' ')).not.toContain('پرونده شماره');
    const made = await madeFor(gateway.pool, { tenantId: tenants.edge, channel: handoff.uniqueId ?? '' });
    expect(made).toEqual({ cases: [], tasks: [], audit: [] });
    expect(await refusals(gateway.pool, tenants.edge)).toEqual([{ action: 'support.case.view', outcome: 'denied' }]);
  });
});
