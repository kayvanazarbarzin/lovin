// Telegram-style Bot API client shared by Bale and Telegram (ADR-005 §Channel 2: Bale's API at
// tapi.bale.ai is Telegram-like). The token is part of every URL, so URLs and raw errors are never
// logged or returned; failures carry only the provider, the method and the API's `description`.
// `dispatcher` routes the calls through the tenant's proxy when the admin chose one (T-203).
import { fetch, FormData, type Dispatcher } from 'undici';
import { z } from 'zod';

export type BotProvider = 'bale' | 'telegram';
export const BOT_API_BASE: Record<BotProvider, string> = {
  bale: 'https://tapi.bale.ai',
  telegram: 'https://api.telegram.org',
};
const LABEL: Record<BotProvider, string> = { bale: 'Bale', telegram: 'Telegram' };

const reply = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  description: z.string().optional(),
  error_code: z.number().optional(),
  parameters: z.object({ retry_after: z.number().optional() }).optional(),
});

export class BotApiError extends Error {
  readonly method: string;
  readonly code: number | undefined;
  /** Seconds the API asked us to wait (HTTP 429). */
  readonly retryAfter: number | undefined;
  constructor(
    label: string,
    method: string,
    detail: { description: string; code?: number; retryAfter?: number },
  ) {
    super(`${label} ${method} failed: ${detail.description}`);
    this.method = method;
    this.code = detail.code;
    this.retryAfter = detail.retryAfter;
  }
}

export interface BotApiOptions {
  provider: BotProvider;
  token: string;
  baseUrl?: string;
  dispatcher?: Dispatcher;
  timeoutMs?: number;
}

export interface BotFile {
  name: string;
  contentType: string;
  content: Buffer;
}

export type BotApi = ReturnType<typeof botApi>;

const baseOf = (options: BotApiOptions) =>
  (options.baseUrl ?? BOT_API_BASE[options.provider]).replace(/\/$/, '');

/** Downloads a file by its `file_path` (from getFile), refusing bodies above `maxBytes`. */
async function download(options: BotApiOptions, filePath: string, maxBytes: number) {
  const label = LABEL[options.provider];
  const url = `${baseOf(options)}/file/bot${options.token}/${filePath.split('/').map(encodeURIComponent).join('/')}`;
  let response;
  try {
    response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
      ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}),
    });
  } catch {
    throw new BotApiError(label, 'download', { description: 'network error' });
  }
  if (!response.ok)
    throw new BotApiError(label, 'download', { description: `HTTP ${response.status}` });
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > maxBytes) throw new BotApiError(label, 'download', { description: 'too large' });
  const body = Buffer.from(await response.arrayBuffer());
  if (body.length > maxBytes)
    throw new BotApiError(label, 'download', { description: 'too large' });
  return body;
}

function caller(options: BotApiOptions) {
  const label = LABEL[options.provider];
  const base = baseOf(options);
  return async function call<T>(method: string, body: string | FormData): Promise<T> {
    let response;
    try {
      response = await fetch(`${base}/bot${options.token}/${method}`, {
        method: 'POST',
        ...(typeof body === 'string' ? { headers: { 'content-type': 'application/json' } } : {}),
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
        ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}),
      });
    } catch {
      throw new BotApiError(label, method, { description: 'network error' });
    }
    const parsed = reply.safeParse(await response.json().catch(() => null));
    if (!parsed.success)
      throw new BotApiError(label, method, { description: `HTTP ${response.status}` });
    const data = parsed.data;
    if (data.ok) return data.result as T;
    const retryAfter = data.parameters?.retry_after;
    throw new BotApiError(label, method, {
      description: data.description ?? 'not ok',
      ...(data.error_code === undefined ? {} : { code: data.error_code }),
      ...(retryAfter === undefined ? {} : { retryAfter }),
    });
  };
}

/** Images go as photos, everything else as documents. */
function fileForm(chatId: string, file: BotFile, caption?: string) {
  const photo = /^image\/(jpeg|png|webp)$/.test(file.contentType);
  const form = new FormData();
  form.set('chat_id', chatId);
  if (caption) form.set('caption', caption);
  const blob = new Blob([new Uint8Array(file.content)], { type: file.contentType });
  form.set(photo ? 'photo' : 'document', blob, file.name);
  return { method: photo ? 'sendPhoto' : 'sendDocument', form };
}

export function botApi(options: BotApiOptions) {
  const call = caller(options);
  const json = <T>(method: string, params: Record<string, unknown> = {}) =>
    call<T>(method, JSON.stringify(params));
  return {
    getMe: () => json<{ id: number; username?: string }>('getMe'),
    setWebhook: (url: string, secretToken: string) =>
      json<boolean>('setWebhook', { url, secret_token: secretToken, allowed_updates: ['message'] }),
    getWebhookInfo: () => json<{ url: string; pending_update_count?: number }>('getWebhookInfo'),
    deleteWebhook: () => json<boolean>('deleteWebhook'),
    sendMessage: (chatId: string, text: string) =>
      json<{ message_id: number }>('sendMessage', { chat_id: chatId, text }),
    getFile: (fileId: string) =>
      json<{ file_id: string; file_path?: string; file_size?: number }>('getFile', {
        file_id: fileId,
      }),
    download: (filePath: string, maxBytes: number) => download(options, filePath, maxBytes),
    getChatMember: (chatId: string, userId: number) =>
      json<{ status: string; can_post_messages?: boolean }>('getChatMember', {
        chat_id: chatId,
        user_id: userId,
      }),
    sendFile: (chatId: string, file: BotFile, caption?: string) => {
      const { method, form } = fileForm(chatId, file, caption);
      return call<{ message_id: number }>(method, form);
    },
  };
}
