import { describe, expect, it } from 'vitest';
import { CATALOG, valueSchema } from './catalog.ts';
import { botApiUrlsSchema, jitsiSchema } from './integration-endpoints.ts';

const definition = (key: string) => {
  const found = CATALOG.find((item) => item.key === key);
  if (!found) throw new Error(`missing ${key}`);
  return found;
};

describe('channel, AI and meeting endpoints (T-350)', () => {
  it('Bot API URLs: any subset of providers, http(s) without credentials', () => {
    expect(botApiUrlsSchema.parse({ bale: 'https://tapi.bale.ai' })).toEqual({
      bale: 'https://tapi.bale.ai',
    });
    for (const value of [
      {},
      { bale: 'https://user:pass@tapi.bale.ai' },
      { telegram: 'file:///etc/passwd' },
      { eitaa: 'https://eitaa.example' },
    ])
      expect(botApiUrlsSchema.safeParse(value).success).toBe(false);
  });

  it('URL settings use the endpoint schema, not the generic url type', () => {
    const gateway = valueSchema(definition('ai.gateway_url'));
    expect(gateway.safeParse('http://ai-gateway:8090').success).toBe(true);
    expect(gateway.safeParse('ldap://directory').success).toBe(false);
    expect(gateway.safeParse('http://a:b@ai-gateway:8090').success).toBe(false);
  });

  it('Jitsi: public URL, app id and XMPP domain', () => {
    const value = { public_url: 'https://meet.example.ir', app_id: 'lavin', domain: 'meet.jitsi' };
    expect(jitsiSchema.parse(value)).toEqual(value);
    expect(jitsiSchema.safeParse({ ...value, app_id: 'bad id' }).success).toBe(false);
    expect(jitsiSchema.safeParse({ ...value, app_secret: 'inline' }).success).toBe(false);
  });

  it('all are global, critical, tested and need admin.integrations.manage', () => {
    for (const key of [
      'channels.bot_api_urls',
      'ai.gateway_url',
      'ai.ollama_url',
      'ai.vllm_url',
      'meet.jitsi',
    ])
      expect(definition(key)).toMatchObject({
        scope: 'global',
        sensitivity: 'critical',
        requiresRestart: false,
        requiredPermission: 'admin.integrations.manage',
        testAction: expect.any(String),
      });
  });
});
