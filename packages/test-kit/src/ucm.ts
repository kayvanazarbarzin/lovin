// Test stand-in for a Grandstream UCM (T-530), built from the IPPBX HTTPS API and WebSocket API
// guides: `POST /api` with challenge → login (md5(challenge + password)) → cookie in every body,
// and `/websockify` opened with that cookie as `session-identify`, answering `subscribe` and
// `heartbeat` and pushing ActiveCallStatus. Plain HTTP/WS (the driver's `tls: false`), test only.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';

type Fields = Record<string, unknown>;
type Answer = { status: number; response?: Fields };

export interface UcmRequest {
  action: string;
  /** The user of a challenge / login, else the owner of the request's cookie. */
  user: string | null;
  fields: Fields;
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const md5 = (text: string) => createHash('md5').update(text).digest('hex');

function newStand() {
  return {
    requests: [] as UcmRequest[],
    socketCookies: [] as string[],
    bridged: [] as Fields[],
    unbridged: [] as Fields[],
    queues: [] as Fields[],
    queueCalling: {} as Record<string, number>,
    accounts: [] as Fields[],
    /** Answer to `subscribe` (0, or e.g. -9) and whether heartbeats are answered. */
    subscribeStatus: 0,
    answerHeartbeat: true,
    /** Overrides for one action, e.g. `{ Hangup: { status: -16 } }`. */
    answers: {} as Record<string, Answer>,
  };
}

interface State {
  users: Record<string, string>;
  challenges: Map<string, string>;
  /** cookie → user */
  cookies: Map<string, string>;
  sockets: Set<Duplex>;
  subscribed: Set<Duplex>;
  stand: ReturnType<typeof newStand>;
}

/** One unmasked server text frame. */
function frame(text: string) {
  const payload = Buffer.from(text);
  const size = payload.length;
  if (size < 126) return Buffer.concat([Buffer.from([0x81, size]), payload]);
  const header = Buffer.alloc(size < 65_536 ? 4 : 10);
  header[0] = 0x81;
  header[1] = size < 65_536 ? 126 : 127;
  if (size < 65_536) header.writeUInt16BE(size, 2);
  else header.writeBigUInt64BE(BigInt(size), 2);
  return Buffer.concat([header, payload]);
}

/** Complete masked client frames → (opcode, text); returns the unread rest. */
function readFrames(buffer: Buffer, onFrame: (opcode: number, text: string) => void): Buffer {
  let rest = buffer;
  while (rest.length >= 6) {
    const opcode = (rest[0] ?? 0) & 0x0f;
    let size = (rest[1] ?? 0) & 0x7f;
    let offset = 2;
    if (size === 126) [size, offset] = [rest.readUInt16BE(2), 4];
    else if (size === 127) [size, offset] = [Number(rest.readBigUInt64BE(2)), 10];
    if (rest.length < offset + 4 + size) break;
    const mask = rest.subarray(offset, offset + 4);
    const payload = Buffer.from(rest.subarray(offset + 4, offset + 4 + size));
    payload.forEach((byte, index) => (payload[index] = byte ^ (mask[index % 4] ?? 0)));
    onFrame(opcode, payload.toString('utf8'));
    rest = rest.subarray(offset + 4 + size);
  }
  return rest;
}

function login(state: State, user: string, request: Fields): Answer {
  if (request['action'] === 'challenge') {
    const challenge = randomBytes(8).toString('hex');
    state.challenges.set(user, challenge);
    return state.users[user] ? { status: 0, response: { challenge } } : { status: -37 };
  }
  const password = state.users[user];
  const challenge = state.challenges.get(user);
  if (!password || !challenge || request['token'] !== md5(challenge + password))
    return { status: -37 };
  const cookie = `sid${randomBytes(6).toString('hex')}`;
  state.cookies.set(cookie, user);
  return { status: 0, response: { cookie } };
}

function reads(state: State, action: string, request: Fields): Answer {
  const { stand } = state;
  const page = (key: string, items: Fields[]) => ({
    status: 0,
    response: { [key]: items, page: 1, total_item: items.length, total_page: 1 },
  });
  if (action === 'listBridgedChannels') return page('channel', stand.bridged);
  if (action === 'listUnBridgedChannels') return page('channel', stand.unbridged);
  if (action === 'listQueue') return page('queue', stand.queues);
  if (action === 'listAccount') return page('account', stand.accounts);
  if (action !== 'getQueueCalling') return { status: 0, response: { need_apply: 'no' } };
  const extension = String(request['extension']);
  const member = Array.from({ length: stand.queueCalling[extension] ?? 0 }, (_, index) => ({
    callerchannel: `PJSIP/trunk_1-${index}`,
    position: index + 1,
  }));
  return { status: 0, response: { CallQueues: { extension, member } } };
}

function api(state: State, request: Fields): Answer {
  const action = String(request['action'] ?? '');
  const cookie = String(request['cookie'] ?? '');
  if (action === 'challenge' || action === 'login') {
    const user = String(request['user'] ?? '');
    state.stand.requests.push({ action, user, fields: request });
    return login(state, user, request);
  }
  const owner = state.cookies.get(cookie) ?? null;
  state.stand.requests.push({ action, user: owner, fields: request });
  if (!owner) return { status: -6 };
  if (action !== 'logout') return state.stand.answers[action] ?? reads(state, action, request);
  state.cookies.delete(cookie);
  return { status: 0, response: {} };
}

function handle(state: State, request: IncomingMessage, response: ServerResponse) {
  let body = '';
  request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
  request.on('end', () => {
    let answer: Answer = { status: -1 };
    try {
      const parsed = JSON.parse(body) as { request?: Fields };
      if (request.url === '/api' && parsed.request) answer = api(state, parsed.request);
    } catch {
      answer = { status: -1 };
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
  });
}

function onMessage(state: State, socket: Duplex, text: string) {
  const message = (JSON.parse(text) as { message?: Fields }).message ?? {};
  const action = String(message['action']);
  const reply = (status: number | string) => {
    const answer = { action, transactionid: message['transactionid'], status };
    socket.write(frame(JSON.stringify({ type: 'response', message: answer })));
  };
  if (action === 'subscribe') {
    if (state.stand.subscribeStatus === 0) state.subscribed.add(socket);
    reply(state.stand.subscribeStatus);
  }
  if (action === 'heartbeat' && state.stand.answerHeartbeat) reply('0');
}

function upgrade(state: State, request: IncomingMessage, socket: Duplex) {
  const cookie = /session-identify=([^;\s]+)/.exec(request.headers.cookie ?? '')?.[1] ?? '';
  const key = request.headers['sec-websocket-key'];
  if (request.url !== '/websockify' || !state.cookies.has(cookie) || typeof key !== 'string') {
    socket.end('HTTP/1.1 401 Unauthorized\r\nconnection: close\r\n\r\n');
    return;
  }
  state.stand.socketCookies.push(cookie);
  const accept = createHash('sha1')
    .update(key + WS_GUID)
    .digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n' +
      `sec-websocket-accept: ${accept}\r\n\r\n`,
  );
  state.sockets.add(socket);
  let pending: Buffer = Buffer.alloc(0);
  socket.on('data', (chunk: Buffer) => {
    pending = readFrames(Buffer.concat([pending, chunk]), (opcode, text) => {
      if (opcode === 0x1) onMessage(state, socket, text);
      if (opcode === 0x8) socket.end(Buffer.from([0x88, 0]));
    });
  });
  socket.on('close', () => (state.sockets.delete(socket), state.subscribed.delete(socket)));
  socket.on('error', () => socket.destroy());
}

function controls(state: State, server: Server) {
  return {
    port: () => (server.address() as AddressInfo).port,
    /** Pushes one ActiveCallStatus notify to every subscribed socket. */
    push(eventbody: Fields[]) {
      const notify = { action: 'notify', eventname: 'ActiveCallStatus', eventbody };
      const text = JSON.stringify({ type: 'request', message: [notify] });
      for (const socket of state.subscribed) socket.write(frame(text));
    },
    subscribers: () => state.subscribed.size,
    /** Cuts every socket and forgets every cookie, as a UCM restart would. */
    drop() {
      state.cookies.clear();
      for (const socket of state.sockets) socket.destroy();
    },
    close: () =>
      new Promise<void>((done) => {
        for (const socket of state.sockets) socket.destroy();
        server.close(() => done());
      }),
  };
}

/** `users`: API user → password. */
export async function startUcmStandIn(users: Record<string, string>) {
  const state: State = {
    users,
    challenges: new Map(),
    cookies: new Map(),
    sockets: new Set(),
    subscribed: new Set(),
    stand: newStand(),
  };
  const server = createServer((request, response) => handle(state, request, response));
  server.on('upgrade', (request: IncomingMessage, socket: Duplex) =>
    upgrade(state, request, socket),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return Object.assign(state.stand, controls(state, server));
}

export type UcmStandIn = Awaited<ReturnType<typeof startUcmStandIn>>;
