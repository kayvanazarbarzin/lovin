// clamd stand-in for upload tests: speaks the real INSTREAM protocol and reports any body
// containing EICAR as infected; answers PING with PONG (settings test, T-349).
import { createServer, type Server } from 'node:net';

const COMMAND = 'zINSTREAM\0'.length;

/** The streamed file once the zero-length terminator chunk has arrived, else null. */
function streamedFile(received: Buffer): Buffer | null {
  const parts: Buffer[] = [];
  let offset = COMMAND;
  while (offset + 4 <= received.length) {
    const length = received.readUInt32BE(offset);
    if (length === 0) return Buffer.concat(parts);
    if (offset + 4 + length > received.length) return null;
    parts.push(received.subarray(offset + 4, offset + 4 + length));
    offset += 4 + length;
  }
  return null;
}

/** clamd stand-in: answers PING and INSTREAM; `EICAR` anywhere in the body = infected. */
export async function startClamdStub(): Promise<Server> {
  const server = createServer((socket) => {
    let received = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      received = Buffer.concat([received, chunk]);
      if (received.toString('latin1').startsWith('zPING\0')) return void socket.end('PONG\0');
      const file = streamedFile(received);
      if (!file) return;
      const infected = file.includes(Buffer.from('EICAR'));
      socket.end(infected ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return server;
}
