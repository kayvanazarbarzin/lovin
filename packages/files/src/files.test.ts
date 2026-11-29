import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { detectFileType, FILE_TYPE_NAMES, parseReply, scanBuffer } from './index.ts';

const PDF = Buffer.from('%PDF-1.7\n%âãÏÓ\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

describe('detectFileType', () => {
  it('needs both an allowed declared type and a matching signature', () => {
    expect(detectFileType(PDF, 'application/pdf', FILE_TYPE_NAMES)).toBe('pdf');
    expect(detectFileType(PNG, 'image/png; charset=binary', ['png'])).toBe('png');
    expect(detectFileType(PDF, 'image/png', FILE_TYPE_NAMES)).toBeNull();
    expect(detectFileType(PDF, 'application/pdf', ['png'])).toBeNull();
    expect(detectFileType(PNG, 'application/x-msdownload', FILE_TYPE_NAMES)).toBeNull();
  });

  it('accepts UTF-8 Persian text and refuses binary labelled as text', () => {
    expect(detectFileType(Buffer.from('نام,تلفن\n'), 'text/csv', ['csv'])).toBe('csv');
    expect(detectFileType(PNG, 'text/plain', ['txt'])).toBeNull();
  });
});

describe('clamd', () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  it('parses OK, FOUND and errors', () => {
    expect(parseReply('stream: OK\0')).toEqual({ status: 'clean' });
    expect(parseReply('stream: Eicar-Signature FOUND\0')).toEqual({
      status: 'infected',
      signature: 'Eicar-Signature',
    });
    expect(parseReply('INSTREAM size limit exceeded. ERROR\0').status).toBe('unavailable');
  });

  it('streams INSTREAM frames and reads the verdict', async () => {
    let received = Buffer.alloc(0);
    server = createServer((socket) => {
      socket.on('data', (chunk) => {
        received = Buffer.concat([received, chunk]);
        if (received.subarray(-4).equals(Buffer.alloc(4))) socket.end('stream: OK\0');
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    expect(await scanBuffer({ host: '127.0.0.1', port }, Buffer.from('hello'))).toEqual({
      status: 'clean',
    });
    expect(received.subarray(0, 10).toString()).toBe('zINSTREAM\0');
    expect(received.readUInt32BE(10)).toBe(5);
  });

  it('is unavailable, never clean, when clamd cannot be reached', async () => {
    const result = await scanBuffer({ host: '127.0.0.1', port: 1, timeoutMs: 2_000 }, PDF);
    expect(result.status).toBe('unavailable');
  });
});
