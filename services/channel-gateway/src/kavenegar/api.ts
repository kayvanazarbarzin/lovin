// Kavenegar REST client (T-531, https://kavenegar.com/rest.html): `POST {base}/{API key}/{method}`
// with a form body; every answer carries `return.status` (200 = done) and `entries`. The key is a
// path segment, so URLs and raw errors are never logged or returned: failures carry only the method
// and Kavenegar's status code. Message text goes in the body, never in the URL.
import { fetch, type Dispatcher } from 'undici';
import { z } from 'zod';

export const KAVENEGAR_API_BASE = 'https://api.kavenegar.com/v1';
/** `sms/inboxpaged.json` answers at most this many messages per call. */
export const INBOX_PAGE = 200;

const reply = z.object({
  return: z.object({ status: z.number().int() }),
  entries: z.unknown().optional(),
});

export class KavenegarApiError extends Error {
  readonly method: string;
  readonly status: string;
  constructor(method: string, status: string) {
    super(`Kavenegar ${method} failed: ${status}`);
    this.method = method;
    this.status = status;
  }
}

export interface KavenegarApiOptions {
  apiKey: string;
  baseUrl?: string | undefined;
  dispatcher?: Dispatcher | undefined;
  timeoutMs?: number;
}

/** One received SMS as `sms/inboxpaged.json` lists it. */
export const inboxEntrySchema = z.object({
  messageid: z.number().int(),
  message: z.string().max(10_000),
  sender: z.string().min(1).max(32),
  receptor: z.string().max(32),
  /** Unix seconds. */
  date: z.number().int(),
});
export type InboxEntry = z.infer<typeof inboxEntrySchema>;

const sentSchema = z.array(z.object({ messageid: z.number().int() })).min(1);
const inboxSchema = z.array(inboxEntrySchema).nullish();

export interface SmsToSend {
  receptor: string;
  sender: string;
  message: string;
  /** Kavenegar sends nothing for a `localid` it already has and returns the earlier record. */
  localid?: number | undefined;
}

export type KavenegarApi = ReturnType<typeof kavenegarApi>;

/** One API call; its `entries` when `return.status` is 200. */
async function call(
  options: KavenegarApiOptions,
  method: string,
  params: Record<string, string> = {},
): Promise<unknown> {
  const base = (options.baseUrl ?? KAVENEGAR_API_BASE).replace(/\/$/, '');
  let parsed;
  try {
    const response = await fetch(`${base}/${options.apiKey}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}),
    });
    parsed = reply.safeParse(await response.json());
  } catch {
    throw new KavenegarApiError(method, 'unreachable');
  }
  if (!parsed.success) throw new KavenegarApiError(method, 'malformed answer');
  const status = parsed.data.return.status;
  if (status !== 200) throw new KavenegarApiError(method, String(status));
  return parsed.data.entries;
}

async function inbox(
  options: KavenegarApiOptions,
  input: { line: string; read: boolean; page?: number },
) {
  const method = 'sms/inboxpaged.json';
  const params = { linenumber: input.line, isread: input.read ? '1' : '0' };
  const page = input.page ? { pagenumber: String(input.page) } : {};
  const entries = inboxSchema.safeParse(await call(options, method, { ...params, ...page }));
  if (!entries.success) throw new KavenegarApiError(method, 'malformed answer');
  return entries.data ?? [];
}

export function kavenegarApi(options: KavenegarApiOptions) {
  return {
    info: () => call(options, 'account/info.json'),
    send: async (sms: SmsToSend) => {
      const { localid, ...fields } = sms;
      const params = localid === undefined ? fields : { ...fields, localid: String(localid) };
      const sent = sentSchema.safeParse(await call(options, 'sms/send.json', params));
      if (!sent.success) throw new KavenegarApiError('sms/send.json', 'malformed answer');
      return sent.data[0]?.messageid ?? 0;
    },
    /** Unread messages of the line; Kavenegar marks the ones it returns as read. */
    unread: (line: string) => inbox(options, { line, read: false }),
    /** One page of the line's read messages of the last two days (the API's default window). */
    read: (line: string, page: number) => inbox(options, { line, read: true, page }),
  };
}
