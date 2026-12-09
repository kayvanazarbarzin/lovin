// ClamAV adapter: clamd INSTREAM over TCP (LICENSE-DECISION: ClamAV runs as a separate service, no
// linking). A connection failure, timeout or clamd ERROR is `unavailable`, never `clean`.
import { connect } from 'node:net';

export interface ClamdAddress {
  host: string;
  port: number;
}
export interface ClamdConfig extends ClamdAddress {
  timeoutMs?: number;
  /** Address read before each scan (T-349: the admin's setting); `host`/`port` otherwise. */
  current?: () => Promise<ClamdAddress>;
}

export type ScanResult =
  | { status: 'clean' }
  | { status: 'infected'; signature: string }
  | { status: 'unavailable'; reason: string };

const CHUNK = 64 * 1024;

function frames(body: Buffer): Buffer[] {
  const parts: Buffer[] = [Buffer.from('zINSTREAM\0')];
  for (let offset = 0; offset < body.length; offset += CHUNK) {
    const chunk = body.subarray(offset, offset + CHUNK);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(chunk.length);
    parts.push(length, chunk);
  }
  parts.push(Buffer.alloc(4));
  return parts;
}

/** Parses clamd's reply, e.g. `stream: OK` or `stream: Eicar-Signature FOUND`. */
export function parseReply(reply: string): ScanResult {
  const text = reply.replace(/\0/g, '').trim();
  if (/^stream: OK$/.test(text)) return { status: 'clean' };
  const found = /^stream: (.+) FOUND$/.exec(text);
  if (found?.[1]) return { status: 'infected', signature: found[1] };
  return { status: 'unavailable', reason: text || 'empty reply' };
}

/** One clamd exchange: writes `parts`, collects the reply until clamd closes the connection. */
function exchange(address: ClamdAddress, parts: Buffer[], timeoutMs: number) {
  return new Promise<ScanResult | string>((resolve) => {
    const socket = connect({ host: address.host, port: address.port });
    const chunks: Buffer[] = [];
    const finish = (result: ScanResult | string) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs, () => finish({ status: 'unavailable', reason: 'timeout' }));
    socket.on('error', (error) => finish({ status: 'unavailable', reason: error.message }));
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    socket.on('connect', () => {
      for (const part of parts) socket.write(part);
    });
  });
}

export async function scanBuffer(config: ClamdConfig, body: Buffer): Promise<ScanResult> {
  let address: ClamdAddress = config;
  try {
    if (config.current) address = await config.current();
  } catch (error) {
    return { status: 'unavailable', reason: error instanceof Error ? error.message : 'address' };
  }
  const reply = await exchange(address, frames(body), config.timeoutMs ?? 30_000);
  return typeof reply === 'string' ? parseReply(reply) : reply;
}

/** clamd answers `PONG` (T-349 test action); anything else is the reason it is not usable. */
export async function pingClamd(address: ClamdAddress, timeoutMs = 5_000): Promise<string | null> {
  const reply = await exchange(address, [Buffer.from('zPING\0')], timeoutMs);
  if (typeof reply !== 'string') return reply.status === 'unavailable' ? reply.reason : 'no reply';
  return reply.replace(/\0/g, '').trim() === 'PONG'
    ? null
    : `unexpected reply: ${reply.slice(0, 80)}`;
}
