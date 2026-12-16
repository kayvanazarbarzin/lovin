import { erpHttpSchema } from '@lavin/settings';
import { startSmsPanel, type SmsPanelStandIn } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readErp } from './read.ts';
import type { ErpCall } from './session.ts';

let erp: SmsPanelStandIn;
beforeAll(async () => {
  erp = await startSmsPanel();
});
afterAll(() => erp.close());

const customers = [1, 2, 3, 4, 5].map((id) => ({
  Id: id,
  Name: `مشتری ${id}`,
  Tel: `0912000000${id}`,
}));

function jsonConnector() {
  return erpHttpSchema.parse({
    auth: {
      mode: 'login',
      request: {
        method: 'POST',
        url: `${erp.url}/login`,
        body: { format: 'json', fields: { user: '{username}', pass: '{password}' } },
      },
      session: { from: 'cookie' },
      header: { name: 'Cookie', value: '{session}' },
    },
    customer: {
      request: { method: 'GET', url: `${erp.url}/customers?page={page}&size={page_size}` },
      items: 'Result.Items',
      paging: { size: 2 },
      fields: { id: 'Id', name: 'Name', phone: 'Tel' },
    },
    secrets: { username: 'lavin', password: 'not-a-real-password' },
  });
}

async function read(definition: ReturnType<typeof jsonConnector>, firstPageOnly = false) {
  const calls: ErpCall[] = [];
  const snapshot = await readErp(definition, {
    internalHosts: [erp.host],
    firstPageOnly,
    onCall: async (call) => void calls.push(call),
  });
  return { snapshot, calls };
}

describe('readErp', () => {
  it('logs in, sends the session cookie and reads every page', async () => {
    erp.on('POST /login', { headers: { 'set-cookie': 'sg-auth=abc; HttpOnly; Path=/' } });
    erp.on('GET /customers', (request) => {
      const page = Number(request.query['page']);
      return { json: { Result: { Items: customers.slice((page - 1) * 2, page * 2) } } };
    });
    erp.requests.length = 0;
    const { snapshot, calls } = await read(jsonConnector());
    expect(snapshot.customer?.map((row) => row.id)).toEqual(['1', '2', '3', '4', '5']);
    expect(snapshot.customer?.[0]?.fields).toEqual({ name: 'مشتری 1', phone: '09120000001' });
    expect(
      erp.requests.filter((r) => r.path === '/customers').map((r) => r.headers.cookie),
    ).toEqual(['sg-auth=abc', 'sg-auth=abc', 'sg-auth=abc']);
    expect(JSON.parse(erp.requests[0]?.body ?? '{}')).toEqual({
      user: 'lavin',
      pass: 'not-a-real-password',
    });
    expect(calls.map((call) => `${call.step}:${call.page}:${call.items}`)).toEqual([
      'login:1:0',
      'customer:1:2',
      'customer:2:2',
      'customer:3:1',
    ]);
  });

  it('reads only the first page for a test', async () => {
    const { calls } = await read(jsonConnector(), true);
    expect(calls.map((call) => call.step)).toEqual(['login', 'customer']);
  });

  it('reads a SOAP answer with Basic auth', async () => {
    erp.on('POST /Sales.svc', {
      headers: { 'content-type': 'text/xml' },
      text: `<Envelope><Body><R><Invoice><Id>9</Id><State>Paid</State></Invoice></R></Body></Envelope>`,
    });
    erp.requests.length = 0;
    const definition = erpHttpSchema.parse({
      auth: { mode: 'basic' },
      invoice: {
        request: {
          method: 'POST',
          url: `${erp.url}/Sales.svc`,
          headers: { SOAPAction: 'GetInvoices' },
          body: { format: 'xml', text: '<Envelope><Body><GetInvoices/></Body></Envelope>' },
        },
        answer: 'xml',
        items: 'Envelope.Body.R.Invoice',
        fields: { id: 'Id', status: 'State' },
      },
      secrets: { username: 'lavin', password: 'not-a-real-password' },
    });
    const { snapshot } = await read(definition as ReturnType<typeof jsonConnector>);
    expect(snapshot.invoice).toEqual([{ id: '9', fields: { status: 'Paid' } }]);
    const sent = erp.requests[0];
    expect(sent?.headers.authorization).toBe(
      `Basic ${Buffer.from('lavin:not-a-real-password').toString('base64')}`,
    );
    expect(sent?.headers['content-type']).toBe('text/xml; charset=utf-8');
  });

  it('fails without the secret in its message, and reports the failed call', async () => {
    erp.on('GET /customers', { status: 500, json: { error: 'boom' } });
    const calls: ErpCall[] = [];
    const reading = readErp(jsonConnector(), {
      internalHosts: [erp.host],
      onCall: async (call) => void calls.push(call),
    });
    await expect(reading).rejects.toThrow('customer failed: 500');
    expect(calls.at(-1)).toMatchObject({
      step: 'customer',
      ok: false,
      detail: 'customer failed: 500',
    });
    erp.on('GET /customers', { json: { Result: { Items: [{ Name: 'بی‌شناسه' }] } } });
    await expect(read(jsonConnector())).rejects.toThrow('customer failed: item without id');
  });

  it('refuses a host that is not public and not allowed', async () => {
    const reading = readErp(jsonConnector(), { onCall: async () => undefined });
    await expect(reading).rejects.toThrow('login failed: address not allowed');
  });
});
