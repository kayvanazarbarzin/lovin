import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CATALOG,
  changePermissions,
  fingerprintOf,
  kekFromBytes,
  loadKek,
  openSecret,
  redactLogObject,
  redactUrl,
  sealSecret,
  valueSchema,
  type SettingDefinition,
} from './index.ts';

const base: SettingDefinition = {
  key: 'test.value',
  valueType: 'string',
  scope: 'tenant',
  sensitivity: 'normal',
  requiresRestart: false,
  requiredPermission: 'admin.settings.change',
  labelFa: 'آزمون',
};

describe('valueSchema', () => {
  it.each<[SettingDefinition['valueType'], unknown, unknown]>([
    ['int', 3, 2.5],
    ['bool', true, 'true'],
    ['duration', 'PT8H', '8h'],
    ['url', 'ldaps://dc.lavin.test:636', 'javascript:alert(1)'],
    ['secret_ref', 'channels.bale_token', 'Bale Token'],
    ['json', { retries: [1, 2] }, undefined],
  ])('%s accepts %j and rejects %j', (valueType, valid, invalid) => {
    const schema = valueSchema({ ...base, valueType });
    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse(invalid).success).toBe(false);
  });

  it('enum values come from the definition; every catalog entry has a usable schema', () => {
    const locale = CATALOG.find((definition) => definition.key === 'org.locale');
    if (!locale) throw new Error('org.locale missing');
    expect(valueSchema(locale).safeParse('fa').success).toBe(true);
    expect(valueSchema(locale).safeParse('de').success).toBe(false);
    for (const definition of CATALOG) {
      if (definition.defaultValue === undefined) continue;
      expect(valueSchema(definition).safeParse(definition.defaultValue).success).toBe(true);
    }
  });
});

describe('changePermissions', () => {
  it('asks for admin.settings.change too, but for the AI settings (T-628)', () => {
    const needed = Object.fromEntries(CATALOG.map((item) => [item.key, changePermissions(item)]));
    expect(needed['org.locale']).toContain('admin.settings.change');
    const own = Object.entries(needed).filter(
      ([, permissions]) => !permissions.includes('admin.settings.change'),
    );
    expect(own.map(([key]) => key).sort()).toEqual([
      'ai.first_responder',
      'ai.models',
      'ai.refusal_topics',
      'ai.remote_provider',
      'ai.stt_minutes_per_month',
    ]);
    expect(new Set(own.flatMap(([, permissions]) => permissions))).toEqual(
      new Set(['ai.model.configure']),
    );
  });
});

describe('secret envelope', () => {
  const kek = kekFromBytes(randomBytes(32));
  const address = { tenantId: randomUUID(), name: 'channels.bale_token' };

  it('round-trips and never stores the plaintext', () => {
    const sealed = sealSecret(kek, address, 'توکن-محرمانه-123');
    expect(sealed.ciphertext.includes(Buffer.from('توکن-محرمانه-123'))).toBe(false);
    expect(openSecret(kek, address, sealed)).toBe('توکن-محرمانه-123');
    expect(sealed.fingerprint).toBe(fingerprintOf(kek, address, 'توکن-محرمانه-123'));
    expect(sealed.fingerprint).not.toContain('123');
  });

  it('rejects tampering, another address and another KEK', () => {
    const sealed = sealSecret(kek, address, 'secret');
    const flipped = Buffer.from(sealed.ciphertext);
    flipped[flipped.length - 1] = (flipped.at(-1) ?? 0) ^ 1;
    expect(() => openSecret(kek, address, { ...sealed, ciphertext: flipped })).toThrow();
    expect(() => openSecret(kek, { ...address, name: 'other.name' }, sealed)).toThrow();
    expect(() => openSecret(kekFromBytes(randomBytes(32)), address, sealed)).toThrow(/KEK/);
  });

  it('loads a base64 KEK file and refuses anything else', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'kek-'));
    const bytes = randomBytes(32);
    await writeFile(join(folder, 'good'), bytes.toString('base64') + '\n');
    await writeFile(join(folder, 'short'), randomBytes(16).toString('base64'));
    await writeFile(join(folder, 'text'), 'not base64 at all');
    expect((await loadKek(join(folder, 'good'))).id).toBe(kekFromBytes(bytes).id);
    await expect(loadKek(join(folder, 'short'))).rejects.toThrow(/32 bytes/);
    await expect(loadKek(join(folder, 'text'))).rejects.toThrow(/base64/);
  });
});

describe('log redactor', () => {
  it('redacts secret-like keys at any depth and leaves other fields', () => {
    const redacted = redactLogObject({
      msg: 'ok',
      headers: { authorization: 'Bearer x', 'x-correlation-id': 'c' },
      body: { value: 's3cret', items: [{ apiKey: 'k', name: 'n' }] },
      err: new Error('kept for its serializer'),
    });
    expect(redacted).toMatchObject({
      msg: 'ok',
      headers: { authorization: '[REDACTED]', 'x-correlation-id': 'c' },
      body: { value: '[REDACTED]', items: [{ apiKey: '[REDACTED]', name: 'n' }] },
    });
    expect(redacted['err']).toBeInstanceOf(Error);
  });

  it('redacts secret-like query parameters in URLs', () => {
    expect(redactUrl('/cb?code=1&access_token=abc&state=s')).toBe(
      '/cb?code=1&access_token=%5BREDACTED%5D&state=s',
    );
    expect(redactUrl('/plain/path')).toBe('/plain/path');
    expect(redactUrl('/api/v1/public/sales/documents/example/accept?token=x')).toBe(
      '/api/v1/public/sales/documents/[REDACTED]/accept?token=%5BREDACTED%5D',
    );
  });
});
