// Bale Bot API client (ADR-005 §Channel 2: Telegram-like Bot API at tapi.bale.ai). The token is
// part of every URL, so URLs and raw errors are never logged or returned; failures carry only the
// method name and Bale's `description`.
import { z } from 'zod';

export const BALE_API = 'https://tapi.bale.ai';
const reply = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  description: z.string().optional(),
  error_code: z.number().optional(),
});

export class BaleError extends Error {
  readonly method: string;
  readonly code: number | undefined;
  constructor(method: string, description: string, code?: number) {
    super(`Bale ${method} failed: ${description}`);
    this.method = method;
    this.code = code;
  }
}

export type BaleApi = ReturnType<typeof baleApi>;

export function baleApi(options: { token: string; baseUrl?: string; timeoutMs?: number }) {
  const base = (options.baseUrl ?? BALE_API).replace(/\/$/, '');
  async function call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${base}/bot${options.token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        redirect: 'error',
        signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      });
    } catch {
      throw new BaleError(method, 'network error');
    }
    const body = reply.safeParse(await response.json().catch(() => null));
    if (!body.success) throw new BaleError(method, `HTTP ${response.status}`);
    if (!body.data.ok)
      throw new BaleError(method, body.data.description ?? 'not ok', body.data.error_code);
    return body.data.result as T;
  }
  return {
    getMe: () => call<{ id: number; username?: string }>('getMe'),
    setWebhook: (url: string, secretToken: string) =>
      call<boolean>('setWebhook', { url, secret_token: secretToken, allowed_updates: ['message'] }),
    getWebhookInfo: () => call<{ url: string; pending_update_count?: number }>('getWebhookInfo'),
    deleteWebhook: () => call<boolean>('deleteWebhook'),
    sendMessage: (chatId: string, text: string) =>
      call<{ message_id: number }>('sendMessage', { chat_id: chatId, text }),
  };
}
