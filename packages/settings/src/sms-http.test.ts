import { describe, expect, it } from 'vitest';
import { SMS_PRESETS } from './sms-presets.ts';
import { smsHttpSchema, smsHttpUrls } from './sms-http.ts';

const SECRET = { api_key: 'k'.repeat(24), username: 'lavin', password: 'p'.repeat(16) };

function definitionOf(id: keyof typeof SMS_PRESETS) {
  const preset = SMS_PRESETS[id];
  const secrets = Object.fromEntries(preset.secrets.map((name) => [name, SECRET[name]]));
  return { preset: id, secrets, line: '30001234', ...preset.template };
}

describe('SMS panel definitions (T-531)', () => {
  it('every preset is a valid definition with only its own secrets', () => {
    for (const id of Object.keys(SMS_PRESETS) as (keyof typeof SMS_PRESETS)[]) {
      const parsed = smsHttpSchema.safeParse(definitionOf(id));
      expect(parsed.success, id).toBe(true);
      for (const url of smsHttpUrls(SMS_PRESETS[id].template)) expect(url).toMatch(/^https:\/\//);
    }
  });

  it('refuses a missing secret, an unknown placeholder and a templated host', () => {
    const base = definitionOf('smsir');
    expect(smsHttpSchema.safeParse({ ...base, secrets: {} }).success).toBe(false);
    const unknown = { ...base, send: { ...base.send, url: 'https://api.sms.ir/v1/{cursor}' } };
    expect(smsHttpSchema.safeParse(unknown).success).toBe(false);
    const host = { ...base, health: { ...base.health, url: 'https://{line}.example.com/x' } };
    expect(smsHttpSchema.safeParse(host).success).toBe(false);
    const header = { ...base, health: { ...base.health, headers: { Host: 'internal' } } };
    expect(smsHttpSchema.safeParse(header).success).toBe(false);
  });

  it('a {cursor} needs the message id field', () => {
    const base = definitionOf('ippanel');
    if (base.inbound.mode !== 'polling') throw new Error('ippanel polls');
    const { id: _id, ...fields } = base.inbound.fields;
    const inbound = { ...base.inbound, fields };
    expect(smsHttpSchema.safeParse({ ...base, inbound }).success).toBe(false);
  });
});
