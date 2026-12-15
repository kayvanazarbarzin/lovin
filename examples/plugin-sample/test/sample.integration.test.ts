// @integration — T-549: the signed sample plugin, installed by `installPlugin` and running in its
// sandbox behind its own Squid, used through all four extension points the way Lavin uses them:
// signed event deliveries on the adapter port (ES256, the tenant's event key), Lavin's API with
// its own client token (it reads the case an event names), its UI slots opened with a context
// token (real `contextKeys`), and the channel adapter contract (HMAC) with a secret saved from its
// settings page. Each refusal is checked next to the call it refuses.
import { randomBytes, randomUUID } from 'node:crypto';
import { contextKeys } from '@lavin/api';
import {
  ADAPTER_ROUTES,
  callAdapter,
  EVENT_ID_HEADER,
  eventSignatureHeaders,
  postEvent,
} from '@lavin/http';
import { kekFromBytes } from '@lavin/settings';
import pg from 'pg';
import { afterAll, describe, expect, inject, it } from 'vitest';
import type { LoggedRequest } from './stand-in.ts';

const sample = inject('sample');
const pool = new pg.Pool(sample.database);
const keys = contextKeys(pool, kekFromBytes(Buffer.from(sample.kek, 'base64')));

afterAll(() => pool.end());

function caseEvent(eventType = 'case.created.v1') {
  return JSON.stringify({
    event_id: randomUUID(),
    event_type: eventType,
    occurred_at: new Date().toISOString(),
    tenant_id: sample.tenantId,
    aggregate_type: 'case',
    aggregate_id: sample.caseId,
    aggregate_version: 1,
    payload: {},
  });
}

async function deliver(body: string, audience = sample.clientId) {
  const key = await keys.eventKey(sample.tenantId);
  const eventId = JSON.parse(body).event_id;
  return postEvent({ baseUrl: sample.adapterUrl, eventId, audience, body, key });
}

async function standInLog(): Promise<LoggedRequest[]> {
  const response = await fetch(`${sample.standInUrl}/test/requests`);
  return (await response.json()) as LoggedRequest[];
}

const caseReads = async () =>
  (await standInLog()).filter((entry) => entry.path === `/api/v1/cases/${sample.caseId}`);

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function openSlot(slot: string, token: string) {
  const form = new URLSearchParams({ token, locale: 'fa', dir: 'rtl' });
  const response = await fetch(`${sample.uiUrl}/slots/${slot}`, { method: 'POST', body: form });
  return { status: response.status, html: await response.text() };
}

const mint = (slot: string, audience = sample.clientId) =>
  keys.mint({
    audience,
    userId: randomUUID(),
    tenantId: sample.tenantId,
    slot,
    record: slot === 'case.panel' ? { type: 'case', id: sample.caseId } : null,
  });

describe('sample plugin (T-549)', () => {
  it('takes a signed event once and reads its case with its own client token', async () => {
    const body = caseEvent();
    expect(await deliver(body)).toBe(204);
    const reads = await until(caseReads, (found) => found.length > 0);
    expect(reads).toEqual([expect.objectContaining({ method: 'GET', authorized: true })]);
    const log = await standInLog();
    const token = log.filter((entry) => entry.path.endsWith('/protocol/openid-connect/token'));
    expect(token.length).toBeGreaterThan(0);
    expect(await deliver(body)).toBe(204); // a redelivery: answered, not handled again
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await caseReads()).toHaveLength(1);
  });

  it('refuses a tampered, misaddressed or stale delivery before handling it', async () => {
    expect(await deliver(caseEvent(), `plugin.lavin.sample.${randomUUID()}`)).toBe(401);
    const key = await keys.eventKey(sample.tenantId);
    const send = async (signedBody: string, sentBody: string, now = Date.now()) => {
      const signed = await eventSignatureHeaders(
        key,
        { audience: sample.clientId, body: signedBody },
        now,
      );
      const response = await fetch(`${sample.adapterUrl}/events/v1`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [EVENT_ID_HEADER]: 'x', ...signed },
        body: sentBody,
      });
      return response.status;
    };
    const body = caseEvent('case.closed.v1');
    expect(await send(body, body.replace('case.closed.v1', 'case.assigned.v1'))).toBe(401);
    expect(await send(body, body, Date.now() - 600_000)).toBe(401);
    expect(await send(body, body)).toBe(204);
  });

  it('serves its slot pages with a strict policy and nothing else on the adapter port', async () => {
    const shell = await fetch(`${sample.uiUrl}/slots/case.panel`);
    expect(shell.status).toBe(200);
    const policy = shell.headers.get('content-security-policy') ?? '';
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain('script-src http://localhost:9101');
    expect(policy).toContain('frame-ancestors http://localhost:3000');
    expect(shell.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await fetch(`${sample.uiUrl}/slots/nav.entry`)).status).toBe(404);
    const viaAdapterPort = await fetch(`${sample.adapterUrl}/slots/case.panel`);
    expect(viaAdapterPort.status).toBe(403); // Squid: adapter and event paths only
  });

  it('opens its case panel with a context token once, for its own audience and slot', async () => {
    const { token } = await mint('case.panel');
    const opened = await openSlot('case.panel', token);
    expect(opened.status).toBe(200);
    expect(opened.html).toContain(sample.caseTitle);
    expect(opened.html).toContain('case.created.v1');
    expect((await openSlot('case.panel', token)).status).toBe(401); // a token opens one page
    const other = await mint('case.panel', `plugin.lavin.sample.${randomUUID()}`);
    expect((await openSlot('case.panel', other.token)).status).toBe(401);
    const settings = await mint('settings.section');
    expect((await openSlot('case.panel', settings.token)).status).toBe(401);
    expect((await openSlot('case.panel', 'not-a-token')).status).toBe(401);
  });

  it('keeps a channel account secret from its settings page and sends with it', async () => {
    const page = await openSlot('settings.section', (await mint('settings.section')).token);
    const session = /name="session" value="([^"]+)"/.exec(page.html)?.[1] ?? '';
    const account = randomUUID();
    const secret = randomBytes(24).toString('base64url');
    const form = new URLSearchParams({ session, account, signing_secret: secret });
    const saved = await fetch(`${sample.uiUrl}/slots/settings.section/accounts`, {
      method: 'POST',
      body: form,
    });
    expect(await saved.text()).toContain('ذخیره شد.');
    const target = { baseUrl: sample.adapterUrl, account, secret };
    expect(await callAdapter(target, { route: ADAPTER_ROUTES.health })).toEqual({ up: true });
    const capabilities = await callAdapter(target, { route: ADAPTER_ROUTES.capabilities });
    expect(capabilities).toEqual({ channel: ['text'] });
    const message = { client_msg_id: randomUUID(), to: '+989120000000', text: 'سلام' };
    const call = { route: ADAPTER_ROUTES.channelSend, body: message };
    const first = await callAdapter(target, call);
    expect(first).toEqual({ provider_ref: expect.stringMatching(/^sample-/) });
    expect(await callAdapter(target, call)).toEqual(first); // the same message is sent once
    const wrong = callAdapter({ ...target, secret: randomBytes(24).toString('base64url') }, call);
    await expect(wrong).rejects.toMatchObject({ status: 401 });
    const unknown = callAdapter({ ...target, account: randomUUID() }, call);
    await expect(unknown).rejects.toMatchObject({ status: 404 });
  });
});
