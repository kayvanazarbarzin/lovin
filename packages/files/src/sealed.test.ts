import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openFile, sealFile } from './index.ts';

const kek = { id: 'file:test', key: randomBytes(32) };
const audio = Buffer.from('RIFF....WAVEfmt ضبط');

describe('sealed files', () => {
  it('round-trips and never stores the plaintext', () => {
    const sealed = sealFile(kek, audio, 'tenant/recording-1');
    expect(sealed.body.includes(audio)).toBe(false);
    expect(openFile(kek, sealed, 'tenant/recording-1').equals(audio)).toBe(true);
  });

  it('refuses another record binding, another KEK and changed bytes', () => {
    const sealed = sealFile(kek, audio, 'tenant/recording-1');
    expect(() => openFile(kek, sealed, 'tenant/recording-2')).toThrow();
    expect(() =>
      openFile({ ...kek, key: randomBytes(32) }, sealed, 'tenant/recording-1'),
    ).toThrow();
    expect(() =>
      openFile({ id: 'file:other', key: kek.key }, sealed, 'tenant/recording-1'),
    ).toThrow(/another KEK/);
    const body = Buffer.from(sealed.body);
    body[body.length - 1] = (body[body.length - 1] ?? 0) ^ 1;
    expect(() => openFile(kek, { ...sealed, body }, 'tenant/recording-1')).toThrow();
  });
});
