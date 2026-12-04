// Rubika Bot API client (ADR-005 §Channel 2): `POST botapi.rubika.ir/v3/{token}/{method}` with a JSON
// body; answers are `{ status: 'OK', data }`, anything else is a failure. The token is part of every
// URL, so URLs and raw errors are never logged or returned; failures carry only the method and the
// API's status. `dispatcher` routes the calls through the tenant's proxy when the admin chose one.
import { fetch, type Dispatcher } from 'undici';
import { z } from 'zod';

export const RUBIKA_API_BASE = 'https://botapi.rubika.ir/v3';

const reply = z.object({
  status: z.string(),
  data: z.unknown().optional(),
  dev_message: z.string().nullish(),
});

export class RubikaApiError extends Error {
  readonly method: string;
  readonly status: string;
  constructor(method: string, status: string) {
    super(`Rubika ${method} failed: ${status}`);
    this.method = method;
    this.status = status;
  }
}

export interface RubikaApiOptions {
  token: string;
  baseUrl?: string | undefined;
  dispatcher?: Dispatcher | undefined;
  timeoutMs?: number;
}

/** One update as Rubika sends it (webhook body `update`, or an item of getUpdates). */
export const rubikaUpdateSchema = z.object({
  type: z.string().max(50),
  chat_id: z.string().min(1).max(100),
  new_message: z
    .object({
      message_id: z.union([z.string().max(50), z.number().int()]),
      text: z.string().max(4096).nullish(),
      /** Unix seconds; Rubika sends it as a string. */
      time: z.union([z.string().regex(/^\d{1,12}$/), z.number().int()]),
      sender_id: z.string().max(100).nullish(),
    })
    .optional(),
});
export type RubikaUpdate = z.infer<typeof rubikaUpdateSchema>;

const updatesSchema = z.object({
  updates: z.array(rubikaUpdateSchema).default([]),
  next_offset_id: z.string().nullish(),
});

export type RubikaApi = ReturnType<typeof rubikaApi>;

export function rubikaApi(options: RubikaApiOptions) {
  const base = (options.baseUrl ?? RUBIKA_API_BASE).replace(/\/$/, '');
  async function call<T>(method: string, params: object = {}): Promise<T> {
    let parsed;
    try {
      const response = await fetch(`${base}/${options.token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
        ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}),
      });
      parsed = reply.safeParse(await response.json());
    } catch {
      throw new RubikaApiError(method, 'unreachable');
    }
    if (!parsed.success) throw new RubikaApiError(method, 'malformed answer');
    if (parsed.data.status !== 'OK') throw new RubikaApiError(method, parsed.data.status);
    return parsed.data.data as T;
  }
  return {
    getMe: () => call<{ bot?: { bot_id?: string } }>('getMe'),
    sendMessage: (chatId: string, text: string) =>
      call<{ message_id: string | number }>('sendMessage', { chat_id: chatId, text }),
    getUpdates: async (offsetId: string | null, limit = 50) => {
      const data = await call('getUpdates', {
        limit,
        ...(offsetId ? { offset_id: offsetId } : {}),
      });
      const updates = updatesSchema.safeParse(data);
      if (!updates.success) throw new RubikaApiError('getUpdates', 'malformed answer');
      return updates.data;
    },
    updateBotEndpoints: (url: string) =>
      call<{ status?: string }>('updateBotEndpoints', { url, type: 'ReceiveUpdate' }),
  };
}
