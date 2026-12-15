// One call to an admin-defined SMS panel (T-531). The URL must be https to a public address (http and
// private addresses only for hosts the operator lists in LAVIN_INTERNAL_HOSTS); the check runs before
// each call and again at connect time (a DNS answer that changes to a private address is refused),
// redirects are never followed, answers are capped at 64 KiB. Errors name only the request and the
// HTTP status (plus the success field's value when it is a short code) — never the URL, the body or
// a secret, which may sit in any of them.
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import type { LookupFunction } from 'node:net';
import { checkOutboundUrl, hostPort, isPrivateAddress } from '@lavin/http';
import type { SmsRequest } from '@lavin/settings';
import { Agent, fetch, type Dispatcher } from 'undici';
import { renderRequest, textAt, type RenderedRequest, type Values } from './template.ts';

const MAX_ANSWER = 64 * 1024;

export class SmsPanelError extends Error {}

export interface PanelCallOptions {
  /** `host:port` entries the operator allows on http or private addresses (tests, local panels). */
  internalHosts?: readonly string[] | undefined;
  timeoutMs?: number | undefined;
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

async function readCapped(body: { getReader(): ByteReader } | null): Promise<string> {
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    size += value.byteLength;
    if (size > MAX_ANSWER) {
      await reader.cancel();
      throw new Error('answer too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function send(label: string, rendered: RenderedRequest, options: PanelCallOptions) {
  const dispatcher = await dispatcherFor(rendered.url, options.internalHosts);
  if (dispatcher === null) throw new SmsPanelError(`${label} failed: address not allowed`);
  try {
    const response = await fetch(rendered.url, {
      method: rendered.method,
      headers: rendered.headers,
      ...(rendered.body ? { body: rendered.body.text } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      ...(dispatcher ? { dispatcher } : {}),
    });
    return { status: response.status, text: await readCapped(response.body) };
  } catch {
    throw new SmsPanelError(`${label} failed: unreachable`);
  }
}

function parse(text: string): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/** Renders, sends and checks one request; returns the parsed JSON answer (null when not JSON). */
export async function panelRequest(
  label: string,
  input: { request: SmsRequest; values: Values },
  options: PanelCallOptions = {},
): Promise<unknown> {
  let rendered: RenderedRequest;
  try {
    rendered = renderRequest(input.request, input.values);
  } catch {
    throw new SmsPanelError(`${label} failed: template`);
  }
  const answer = await send(label, rendered, options);
  const json = parse(answer.text);
  const ok = input.request.ok;
  const value = ok ? textAt(json, ok.path) : null;
  const success = answer.status >= 200 && answer.status < 300 && (!ok || value === ok.equals);
  if (success) return json;
  const code = value && /^[\w.-]{1,20}$/.test(value) ? ` ${value}` : '';
  throw new SmsPanelError(`${label} failed: ${answer.status}${code}`);
}
