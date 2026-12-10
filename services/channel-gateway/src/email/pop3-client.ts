// Minimal POP3 client for the email channel (T-354): RFC 1939 commands, CAPA/STLS (RFC 2449/2595)
// and SASL XOAUTH2 for Exchange Online, on node:net/node:tls (no third-party mail library). One
// command at a time; replies are read line by line with byte caps, so a hostile server cannot grow
// memory without bound. Errors carry the step and the server's reply, never the password or token.
import net from 'node:net';
import tls from 'node:tls';
import type { MailLogin } from './oauth2.ts';

export type Pop3Step = 'connect' | 'tls' | 'auth' | 'command';
export type TlsMode = 'implicit' | 'starttls' | 'none';

export class Pop3Error extends Error {
  step: Pop3Step;
  constructor(step: Pop3Step, message: string) {
    super(message);
    this.step = step;
  }
}

export interface Pop3Server {
  host: string;
  port: number;
  /** true = TLS from the first byte (995); false = plain, upgraded by STLS when offered. */
  secure: boolean;
}

const TIMEOUT_MS = 30_000;
/** A reply line (or the unread rest of one) larger than this ends the session. */
const MAX_LINE_BYTES = 1024 * 1024;
const CRLF = Buffer.from('\r\n');
type Socket = net.Socket | tls.TLSSocket;
const ignore = () => {};

interface Reader {
  line(): Promise<Buffer>;
  detach(): void;
}

function lineReader(socket: Socket): Reader {
  let buffer: Buffer = Buffer.alloc(0);
  let failure: Error | null = null;
  let waiter: { resolve: (line: Buffer) => void; reject: (error: Error) => void } | null = null;
  const pump = () => {
    if (!waiter) return;
    const current = waiter;
    const end = buffer.indexOf(CRLF);
    if (end >= 0) {
      waiter = null;
      current.resolve(buffer.subarray(0, end));
      buffer = buffer.subarray(end + 2);
    } else if (failure || buffer.length > MAX_LINE_BYTES) {
      waiter = null;
      current.reject(failure ?? new Pop3Error('command', 'reply line too long'));
    }
  };
  const onData = (chunk: Buffer) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    pump();
  };
  const onEnd = (error?: Error) => {
    failure ??= error ?? new Error('connection closed');
    pump();
  };
  const onError = (error: Error) => onEnd(error);
  const onClose = () => onEnd();
  socket.on('data', onData).on('error', onError).on('close', onClose);
  return {
    line: () =>
      new Promise((resolve, reject) => {
        waiter = { resolve, reject };
        pump();
      }),
    // The TLS socket wrapping this one reports its errors; this one must still have a listener.
    detach: () => {
      socket.off('data', onData).off('error', onError).off('close', onClose).on('error', ignore);
    },
  };
}

const servername = (host: string) => (net.isIP(host) ? undefined : host);

/** Opens the socket; a failure before TCP is up is `connect`, during the TLS handshake `tls`. */
function openSocket(server: Pop3Server): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const address = { host: server.host, port: server.port };
    const socket = server.secure
      ? tls.connect({ ...address, servername: servername(server.host) })
      : net.connect(address);
    let connected = false;
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error('timeout')));
    socket.once('connect', () => (connected = true));
    socket.once('error', (error) =>
      reject(new Pop3Error(connected && server.secure ? 'tls' : 'connect', error.message)),
    );
    socket.once(server.secure ? 'secureConnect' : 'connect', () => resolve(socket));
  });
}

function upgrade(socket: Socket, host: string): Promise<tls.TLSSocket> {
  socket.setTimeout(0);
  return new Promise((resolve, reject) => {
    const secured = tls.connect({ socket, servername: servername(host) });
    secured.setTimeout(TIMEOUT_MS, () => secured.destroy(new Error('timeout')));
    secured.once('error', (error) => reject(new Pop3Error('tls', error.message)));
    secured.once('secureConnect', () => resolve(secured));
  });
}

export interface Pop3Session {
  tls: TlsMode;
  login(login: MailLogin): Promise<void>;
  stat(): Promise<{ count: number; size: number }>;
  /** Message number → unique id (UIDL). */
  uidl(): Promise<Map<number, string>>;
  /** Message number → size in octets (LIST). */
  list(): Promise<Map<number, number>>;
  retrieve(message: number, maxBytes: number): Promise<Buffer>;
  /** The header section only (TOP n 0). */
  headers(message: number): Promise<Buffer>;
  remove(message: number): Promise<void>;
  /** Ends the session; POP3 applies DELE only here. */
  quit(): Promise<void>;
  close(): void;
}

function safeArgument(value: string): string {
  if (/[\r\n]/u.test(value)) throw new Pop3Error('command', 'line break in a command argument');
  return value;
}

/** A connection: writes one command line, reads one status line or a dot-terminated block. */
function protocol(socket: Socket) {
  let reader = lineReader(socket);
  let current = socket;
  const send = (line: string) => current.write(`${line}\r\n`);
  const status = async (step: Pop3Step) => {
    const line = (await reader.line()).toString('utf8');
    if (line.startsWith('+OK') || line.startsWith('+')) return line;
    throw new Pop3Error(step, line.slice(0, 200));
  };
  const block = async (maxBytes: number) => {
    const lines: Buffer[] = [];
    let size = 0;
    for (;;) {
      const line = await reader.line();
      if (line.length === 1 && line[0] === 0x2e) return lines;
      const unstuffed = line[0] === 0x2e ? line.subarray(1) : line;
      size += unstuffed.length + 2;
      if (size > maxBytes) throw new Pop3Error('command', 'reply too large');
      lines.push(unstuffed);
    }
  };
  const swap = (next: Socket) => {
    reader.detach();
    current = next;
    reader = lineReader(next);
  };
  return { send, status, block, swap, socket: () => current };
}

type Connection = ReturnType<typeof protocol>;

async function command(connection: Connection, line: string, step: Pop3Step = 'command') {
  connection.send(line);
  return connection.status(step);
}

const LISTING_BYTES = 8 * 1024 * 1024;

async function listing(connection: Connection, verb: 'UIDL' | 'LIST') {
  await command(connection, verb);
  const entries = new Map<number, string>();
  for (const line of await connection.block(LISTING_BYTES)) {
    const match = /^(\d+) ([\x21-\x7e]{1,70})$/u.exec(line.toString('latin1'));
    if (match?.[1] && match[2]) entries.set(Number(match[1]), match[2]);
  }
  return entries;
}

function joinLines(lines: Buffer[]): Buffer {
  return Buffer.concat(lines.flatMap((line) => [line, CRLF]));
}

async function startTls(connection: Connection, server: Pop3Server): Promise<TlsMode> {
  if (server.secure) return 'implicit';
  connection.send('CAPA');
  const offered = await connection.status('command').then(
    async () => (await connection.block(LISTING_BYTES)).map((line) => line.toString('latin1')),
    () => [] as string[],
  );
  if (!offered.some((capability) => capability.toUpperCase() === 'STLS')) return 'none';
  await command(connection, 'STLS', 'tls');
  connection.swap(await upgrade(connection.socket(), server.host));
  return 'starttls';
}

async function authenticate(connection: Connection, login: MailLogin) {
  const user = safeArgument(login.user);
  if ('password' in login) {
    await command(connection, `USER ${user}`, 'auth');
    await command(connection, `PASS ${safeArgument(login.password)}`, 'auth');
    return;
  }
  const token = `user=${user}\x01auth=Bearer ${safeArgument(login.accessToken)}\x01\x01`;
  await command(connection, 'AUTH XOAUTH2', 'auth');
  const reply = await command(connection, Buffer.from(token).toString('base64'), 'auth');
  if (reply.startsWith('+OK')) return;
  // `+ <base64 error>`: the server wants an empty line, then answers -ERR.
  await command(connection, '', 'auth');
  throw new Pop3Error('auth', 'XOAUTH2 refused');
}

function session(connection: Connection, mode: TlsMode): Pop3Session {
  return {
    tls: mode,
    login: (login) => authenticate(connection, login),
    stat: async () => {
      const [, count, size] = (await command(connection, 'STAT')).split(' ');
      return { count: Number(count), size: Number(size) };
    },
    uidl: () => listing(connection, 'UIDL'),
    list: async () =>
      new Map([...(await listing(connection, 'LIST'))].map(([n, size]) => [n, Number(size)])),
    retrieve: async (message, maxBytes) => {
      await command(connection, `RETR ${message}`);
      return joinLines(await connection.block(maxBytes));
    },
    headers: async (message) => {
      await command(connection, `TOP ${message} 0`);
      return joinLines(await connection.block(LISTING_BYTES));
    },
    remove: async (message) => {
      await command(connection, `DELE ${message}`);
    },
    quit: async () => {
      await command(connection, 'QUIT');
      connection.socket().end();
    },
    close: () => connection.socket().destroy(),
  };
}

/** Connects, reads the greeting and upgrades a plain connection when the server offers STLS. */
export async function openPop3(server: Pop3Server): Promise<Pop3Session> {
  const socket = await openSocket(server);
  const connection = protocol(socket);
  try {
    await connection.status('connect');
    return session(connection, await startTls(connection, server));
  } catch (error) {
    connection.socket().destroy();
    throw error;
  }
}
