import { describe, expect, it } from 'vitest';
import { botApi, BotApiError, updateSchema } from './index.ts';

describe('Bot API driver', () => {
  it('network failures name the method, never the token or URL', async () => {
    const token = '123456:SECRET-token-value';
    for (const [provider, label] of [
      ['bale', 'Bale'],
      ['telegram', 'Telegram'],
    ] as const) {
      const api = botApi({ provider, token, baseUrl: 'http://127.0.0.1:9', timeoutMs: 1_000 });
      const error = await api.getMe().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(BotApiError);
      expect(String((error as Error).message)).toBe(`${label} getMe failed: network error`);
      expect(JSON.stringify(error)).not.toContain('SECRET');
    }
  });

  it('accepts text updates and rejects malformed ones', () => {
    const message = { message_id: 1, date: 1, chat: { id: 5, type: 'private' }, text: 'سلام' };
    expect(updateSchema.safeParse({ update_id: 1, message }).success).toBe(true);
    expect(updateSchema.safeParse({ update_id: '1', message }).success).toBe(false);
    expect(
      updateSchema.safeParse({ update_id: 1, message: { ...message, text: 'x'.repeat(4097) } })
        .success,
    ).toBe(false);
  });
});
