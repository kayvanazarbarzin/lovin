// Channel accounts admin model (T-341, T-202 API): API shapes, form → request body and outcome text.
// Tokens and passwords typed into the form go straight to the API; they are never echoed back,
// kept here or shown — the list only ever has the credential fingerprint.
import type { MessageKey, Translate } from '@lavin/i18n';

export type Provider = 'bale' | 'rubika' | 'telegram' | 'email' | 'webchat';
export const CREATABLE: readonly Provider[] = ['bale', 'telegram', 'email'];

export interface ChannelAccount {
  id: string;
  provider: Provider;
  display_name: string;
  mode: 'webhook' | 'polling';
  status: 'active' | 'disabled' | 'degraded';
  health: 'unknown' | 'up' | 'down';
  version: number;
  pending_version: number | null;
  webhook_url?: string;
  credential_fingerprint: string | null;
  capabilities: Record<string, { supported?: boolean; verified_at?: string | null }>;
}

export interface TestCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

export type AccountOutcome =
  | {
      ok: true;
      message: MessageKey;
      values?: Record<string, string | number>;
      checks?: TestCheck[];
    }
  | { ok: false; code: string; values?: Record<string, string | number>; checks?: TestCheck[] };

const text = (form: FormData, name: string) => String(form.get(name) ?? '').trim();

function server(form: FormData, prefix: 'smtp' | 'imap') {
  return {
    host: text(form, `${prefix}_host`),
    port: Number(text(form, `${prefix}_port`)),
    secure: form.get(`${prefix}_secure`) === 'on',
    user: text(form, `${prefix}_user`),
    password: String(form.get(`${prefix}_password`) ?? ''),
  };
}

/** Bot token or the SMTP/IMAP settings; `undefined` when an edit leaves the credential empty. */
export function credentialsOf(form: FormData, provider: Provider) {
  if (provider !== 'email') {
    const token = text(form, 'token');
    return token ? { token } : undefined;
  }
  const smtp = server(form, 'smtp');
  const imap = server(form, 'imap');
  if (!smtp.password && !imap.password) return undefined;
  return { from: text(form, 'from'), smtp, imap };
}

const modeOf = (form: FormData, provider: Provider) =>
  provider === 'email' ? 'polling' : text(form, 'mode') === 'polling' ? 'polling' : 'webhook';

/** POST body; null when a field the API needs is missing. */
export function createBody(form: FormData) {
  const provider = text(form, 'provider') as Provider;
  if (!CREATABLE.includes(provider)) return null;
  const credentials = credentialsOf(form, provider);
  if (!credentials) return null;
  return {
    provider,
    display_name: text(form, 'display_name'),
    mode: modeOf(form, provider),
    credentials,
  };
}

/** PUT body (a new pending version); an empty credential keeps the latest one. */
export function updateBody(form: FormData, provider: Provider) {
  const credentials = credentialsOf(form, provider);
  return {
    display_name: text(form, 'display_name'),
    ...(provider === 'email' ? {} : { mode: modeOf(form, provider) }),
    ...(credentials ? { credentials } : {}),
  };
}

/** Optional test target: a chat id / address and a bot channel (`@name` or numeric id). */
export function testBody(form: FormData) {
  const recipient = text(form, 'test_recipient');
  const channel = text(form, 'test_channel');
  return {
    ...(recipient ? { test_recipient: recipient } : {}),
    ...(channel ? { test_channel: channel } : {}),
  };
}

/** Capabilities the last passing test verified, by name. */
export const verifiedCapabilities = (account: ChannelAccount) =>
  Object.entries(account.capabilities)
    .filter(([, value]) => value.verified_at)
    .map(([name]) => name)
    .sort();

const PROBLEMS = new Set([
  'VALIDATION_FAILED',
  'CREDENTIALS_MISMATCH',
  'NO_PENDING_VERSION',
  'VERSION_CHANGED',
  'VERSION_NOT_RESTORABLE',
  'UNSUPPORTED_CAPABILITY',
]);

export function accountOutcomeMessage(outcome: AccountOutcome, t: Translate): string {
  if (outcome.ok) return t(outcome.message, outcome.values);
  if (outcome.code === 'AUTHZ_DENIED') return t('common.forbidden');
  if (outcome.code === 'TEST_FAILED') return t('channels.admin.done.testFailed', outcome.values);
  if (!PROBLEMS.has(outcome.code)) return t('common.error');
  return t(`channels.admin.problem.${outcome.code}` as MessageKey);
}
