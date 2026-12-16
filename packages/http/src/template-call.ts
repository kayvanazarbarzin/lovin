// One call to an admin-defined HTTP endpoint (T-531, shared since T-509). The URL must be https to a
// public address (http and private addresses only for hosts the operator lists in
// LAVIN_INTERNAL_HOSTS); the check runs before each call and again at connect time (a DNS answer
// that changes to a private address is refused), redirects are never followed, answers are capped
// (64 KiB unless the caller sets more). Errors name only the request and the HTTP status (plus the
// success field's value when it is a short code) — never the URL, the body or a secret.
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import type { LookupFunction } from 'node:net';
import { Agent, fetch, type Dispatcher } from 'undici';
import { checkOutboundUrl, hostPort, isPrivateAddress } from './outbound.ts';
import {
  renderRequest,
  textAt,
  type Lists,
  type RenderedRequest,
  type TemplateRequest,
  type Values,
} from './template.ts';

export class TemplateCallError extends Error {}

export interface TemplateCallOptions {
  /** `host:port` entries the operator allows on http or private addresses (tests, local hosts). */
  internalHosts?: readonly string[] | undefined;
  timeoutMs?: number | undefined;
  /** Default 64 KiB. */
  maxAnswerBytes?: number | undefined;
}

export interface TemplateAnswer {
  status: number;
  text: string;
  /** `name=value` of each Set-Cookie header. */
  cookies: string[];
}

const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, found: LookupAddress[]) => {
    if (error) return callback(error, '', 0);
    const first = found[0];
    if (!first || found.some(({ address, family }) => isPrivateAddress(address, family)))
      return callback(new Error('private address'), '', 0);
    if (options.all) return callback(null, found);
    return callback(null, first.address, first.family);
  });
};
let publicAgent: Dispatcher | undefined;
const publicOnly = () => (publicAgent ??= new Agent({ connect: { lookup: guardedLookup } }));

function internalOf(url: URL, internalHosts: readonly string[] = []) {
  const allowed = new Set(internalHosts.map((entry) => entry.trim().toLowerCase()));
  return allowed.has(hostPort(url));
}

/** Whether the request may go out, and through which dispatcher. */
async function dispatcherFor(raw: string, internalHosts?: readonly string[]) {
  const url = URL.parse(raw);
  if (!url) return null;
  const internal = internalOf(url, internalHosts);
  if (!internal && url.protocol !== 'https:') return null;
  const check = await checkOutboundUrl(raw, { internalHosts: internalHosts ?? [] });
  if (!check.ok) return null;
  return internal ? undefined : publicOnly();
}

/** A response body's reader, typed by shape: undici's and the DOM's stream types differ. */
interface ByteReader {
  read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>;
  cancel(): Promise<void>;
}

async function readCapped(body: { getReader(): ByteReader } | null, limit: number) {
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error('answer too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function send(label: string, rendered: RenderedRequest, options: TemplateCallOptions) {
  const dispatcher = await dispatcherFor(rendered.url, options.internalHosts);
  if (dispatcher === null) throw new TemplateCallError(`${label} failed: address not allowed`);
  try {
    const response = await fetch(rendered.url, {
      method: rendered.method,
      headers: rendered.headers,
      ...(rendered.body ? { body: rendered.body.text } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      ...(dispatcher ? { dispatcher } : {}),
    });
    const text = await readCapped(response.body, options.maxAnswerBytes ?? 64 * 1024);
    const cookies = response.headers.getSetCookie().map((line) => line.split(';')[0]?.trim() ?? '');
    return { status: response.status, text, cookies: cookies.filter(Boolean) };
  } catch {
    throw new TemplateCallError(`${label} failed: unreachable`);
  }
}

/** Renders and sends one request; the answer is not checked. */
export async function templateCall(
  label: string,
  input: { request: TemplateRequest; values: Values; lists?: Lists | undefined },
  options: TemplateCallOptions = {},
): Promise<TemplateAnswer> {
  let rendered: RenderedRequest;
  try {
    rendered = renderRequest(input.request, input.values, input.lists);
  } catch {
    throw new TemplateCallError(`${label} failed: template`);
  }
  return send(label, rendered, options);
}

export function parseJson(text: string): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/** The parsed answer when it counts as success (2xx and the request's `ok` check); else throws. */
export function checkedAnswer(
  label: string,
  input: { request: TemplateRequest; answer: TemplateAnswer },
  parse: (text: string) => unknown = parseJson,
): unknown {
  const parsed = parse(input.answer.text);
  const ok = input.request.ok;
  const value = ok ? textAt(parsed, ok.path) : null;
  const status = input.answer.status;
  if (status >= 200 && status < 300 && (!ok || value === ok.equals)) return parsed;
  const code = value && /^[\w.-]{1,20}$/.test(value) ? ` ${value}` : '';
  throw new TemplateCallError(`${label} failed: ${status}${code}`);
}

/** Renders, sends and checks one request; returns the parsed JSON answer (null when not JSON). */
export async function panelRequest(
  label: string,
  input: { request: TemplateRequest; values: Values },
  options: TemplateCallOptions = {},
): Promise<unknown> {
  const answer = await templateCall(label, input, options);
  return checkedAnswer(label, { request: input.request, answer });
}
