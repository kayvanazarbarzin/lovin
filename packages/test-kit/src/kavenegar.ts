// A local Kavenegar REST stand-in (T-531) built from https://kavenegar.com/rest.html: form-encoded
// POST `/v1/{API key}/{scope}/{method}.json`, answers `{return: {status, message}, entries}` with the
// same HTTP status. A repeated `localid` returns the first send's record without a new SMS; an
// unread inbox read returns the line's unread SMS and marks them read, as Kavenegar does.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

type Params = Record<string, string>;

export interface StandInSms {
  messageid: number;
  message: string;
  sender: string;
  receptor: string;
  date: number;
  read: boolean;
}

export interface KavenegarStandIn {
  /** Base URL including `/v1`, as the client takes it. */
  url: string;
  calls: { method: string; params: Params }[];
  sent: { messageid: number; params: Params }[];
  inbox: StandInSms[];
  /** The next answer's status for a method, e.g. `sms/send.json` → 418 (no credit). */
  failNext: Map<string, number>;
  close: () => Promise<void>;
}

interface Answer {
  status: number;
  entries?: unknown;
}

function send(state: KavenegarStandIn, params: Params): Answer {
  const earlier = params['localid']
    ? state.sent.find((item) => item.params['localid'] === params['localid'])
    : undefined;
  const record = earlier ?? { messageid: 7000 + state.sent.length, params };
  if (!earlier) state.sent.push(record);
  const { receptor = '', sender = '', message = '' } = record.params;
  const entry = { messageid: record.messageid, message, status: 1, sender, receptor, cost: 1200 };
  return { status: 200, entries: [{ ...entry, statustext: 'در صف ارسال', date: 1_765_000_000 }] };
}

function inbox(state: KavenegarStandIn, params: Params): Answer {
  const line = state.inbox.filter((sms) => sms.receptor === params['linenumber']);
  const unread = params['isread'] === '0';
  const page = Number(params['pagenumber'] ?? '1');
  const picked = unread
    ? line.filter((sms) => !sms.read).slice(0, 200)
    : line.filter((sms) => sms.read).slice((page - 1) * 200, page * 200);
  for (const sms of picked) sms.read = true;
  return { status: 200, entries: picked.map(({ read: _read, ...entry }) => entry) };
}

function answer(state: KavenegarStandIn, method: string, params: Params): Answer {
  const failure = state.failNext.get(method);
  if (failure) {
    state.failNext.delete(method);
    return { status: failure };
  }
  if (method === 'account/info.json')
    return { status: 200, entries: { remaincredit: 90_000, expiredate: 0, type: 'master' } };
  if (method === 'sms/send.json') return send(state, params);
  if (method === 'sms/inboxpaged.json') return inbox(state, params);
  return { status: 404 };
}

async function formOf(request: IncomingMessage): Promise<Params> {
  let text = '';
  for await (const chunk of request) text += (chunk as Buffer).toString();
  return Object.fromEntries(new URLSearchParams(text));
}

export async function startKavenegar(apiKey: string): Promise<KavenegarStandIn> {
  const state = {
    calls: [],
    sent: [],
    inbox: [],
    failNext: new Map(),
  } as unknown as KavenegarStandIn;
  const server: Server = createServer((request, response) => {
    void formOf(request).then((params) => {
      const [, key, method = ''] =
        /^\/v1\/([^/]+)\/(\w+\/\w+\.json)$/.exec(request.url ?? '') ?? [];
      state.calls.push({ method, params });
      const { status, entries } = key === apiKey ? answer(state, method, params) : { status: 403 };
      response
        .writeHead(status, { 'content-type': 'application/json' })
        .end(
          JSON.stringify({ return: { status, message: String(status) }, entries: entries ?? null }),
        );
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  state.close = () => new Promise<void>((done) => server.close(() => done()));
  return state;
}
