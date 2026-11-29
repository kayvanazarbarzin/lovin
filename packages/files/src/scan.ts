// ClamAV adapter: clamd INSTREAM over TCP (LICENSE-DECISION: ClamAV runs as a separate service, no
// linking). A connection failure, timeout or clamd ERROR is `unavailable`, never `clean`.
import { connect } from 'node:net';

export interface ClamdConfig {
  host: string;
  port: number;
  timeoutMs?: number;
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

export function scanBuffer(config: ClamdConfig, body: Buffer): Promise<ScanResult> {
  return new Promise((resolve) => {
    const socket = connect({ host: config.host, port: config.port });
    const chunks: Buffer[] = [];
    const finish = (result: ScanResult) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(config.timeoutMs ?? 30_000, () =>
      finish({ status: 'unavailable', reason: 'timeout' }),
    );
    socket.on('error', (error) => finish({ status: 'unavailable', reason: error.message }));
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => finish(parseReply(Buffer.concat(chunks).toString('utf8'))));
    socket.on('connect', () => {
      for (const part of frames(body)) socket.write(part);
    });
  });
}
