// T-531: admin-defined SMS panels (`sms_http`). Every URL of a definition must be https to a public
// address (http or a private address only for hosts the operator lists in LAVIN_INTERNAL_HOSTS)
// before a version is stored; the gateway checks again before and while it connects. The account's
// mode follows the definition's inbound mode (the panel's webhook, or polling its inbox).
import { checkOutboundUrl, hostPort } from '@lavin/http';
import { smsHttpUrls, type SmsHttpDefinition } from '@lavin/settings';
import type { ChannelOptions } from './http.ts';

export const isSmsDefinition = (credentials: object): credentials is SmsHttpDefinition =>
  'send' in credentials && 'inbound' in credentials;

async function urlAllowed(raw: string, internalHosts: readonly string[]) {
  const url = URL.parse(raw);
  if (!url) return false;
  const allowed = new Set(internalHosts.map((entry) => entry.trim().toLowerCase()));
  if (!allowed.has(hostPort(url)) && url.protocol !== 'https:') return false;
  return (await checkOutboundUrl(raw, { internalHosts })).ok;
}

/** 422 code when a URL of the definition may not be called, else null. */
export async function smsUrlRefusal(
  options: ChannelOptions,
  definition: SmsHttpDefinition,
): Promise<'URL_NOT_ALLOWED' | null> {
  const internalHosts = options.connection?.internalHosts ?? [];
  for (const url of smsHttpUrls(definition))
    if (!(await urlAllowed(url, internalHosts))) return 'URL_NOT_ALLOWED';
  return null;
}

/** Why an update of an SMS panel account cannot make a version (422 code), or null. */
export async function smsUpdateRefusal(
  options: ChannelOptions,
  input: { mode: string; body: { mode?: string | undefined; credentials?: object | undefined } },
) {
  const { body } = input;
  const definition =
    body.credentials && isSmsDefinition(body.credentials) ? body.credentials : null;
  const mode = definition?.inbound.mode ?? input.mode;
  if (body.mode && body.mode !== mode) return 'MODE_NOT_SUPPORTED';
  return definition ? smsUrlRefusal(options, definition) : null;
}
