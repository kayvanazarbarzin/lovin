// Channel accounts admin model (T-341, T-202 API): API shapes, form → request body and outcome text.
// Tokens and passwords typed into the form go straight to the API; they are never echoed back,
// kept here or shown — the list only ever has the credential fingerprint. T-552: plugin accounts
// (a plugin's channel adapter as the driver, two secrets shared with the plugin). T-531: Kavenegar
// SMS lines (API key + sending line, always polling) and admin-defined SMS panels (`sms_http`).
import type { MessageKey, Translate } from '@lavin/i18n';
import { problemKey } from '../../lib/problems.ts';
import { smsPanelCredentials } from './sms-panel-model.ts';

export type Provider =
  'bale' | 'rubika' | 'telegram' | 'email' | 'webchat' | 'plugin' | 'kavenegar' | 'sms_http';
export const CREATABLE: readonly Provider[] = [
  'bale',
  'telegram',
  'email',
  'plugin',
  'kavenegar',
  'sms_http',
];
/** Providers whose receive mode is not picked in the form: email and Kavenegar poll, a plugin
 * account gets webhooks, and an SMS panel's definition says which (the API reads it there). */
const FIXED_MODE: Partial<Record<Provider, 'webhook' | 'polling' | null>> = {
  email: 'polling',
  kavenegar: 'polling',
  plugin: 'webhook',
  sms_http: null,
};
export const fixedMode = (provider: Provider) => provider in FIXED_MODE;

/** A plugin enabled for the tenant whose manifest declares the adapter (`GET …/plugin-drivers`). */
export interface AdapterPlugin {
  id: string;
  name: string;
  version: string;
  publisher: string;
  capabilities: string[];
}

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
  /** Plugin accounts: the driver and the path the plugin posts inbound messages to. */
  plugin_id?: string;
  webhook_path?: string;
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

export type MailAuth = 'password' | 'oauth2';
export type MailServerKind = 'smtp' | 'imap' | 'pop3';
export type Inbound = 'imap' | 'pop3';

/** Exchange Online servers, filled in when the admin picks OAuth2 (T-354). */
export const EXCHANGE_ONLINE: Record<
  MailServerKind,
  { host: string; port: number; secure: boolean }
> = {
  smtp: { host: 'smtp.office365.com', port: 587, secure: false },
  imap: { host: 'outlook.office365.com', port: 993, secure: true },
  pop3: { host: 'outlook.office365.com', port: 995, secure: true },
};
export const DEFAULT_PORT: Record<MailServerKind, number> = { smtp: 465, imap: 993, pop3: 995 };

function server(form: FormData, prefix: MailServerKind, auth: MailAuth) {
  const password = String(form.get(`${prefix}_password`) ?? '');
  return {
    host: text(form, `${prefix}_host`),
    port: Number(text(form, `${prefix}_port`)),
    secure: form.get(`${prefix}_secure`) === 'on',
    user: text(form, `${prefix}_user`),
    ...(auth === 'password' ? { password } : {}),
  };
}

function mailAuth(form: FormData, auth: MailAuth) {
  if (auth === 'password') return { type: 'password' as const };
  return {
    type: 'oauth2' as const,
    tenant: text(form, 'oauth_tenant'),
    client_id: text(form, 'oauth_client_id'),
    client_secret: String(form.get('oauth_client_secret') ?? ''),
  };
}

/** SMTP plus one inbound server (IMAP or POP3), logging in by password or Exchange OAuth2. */
function mailCredentials(form: FormData) {
  const auth: MailAuth = text(form, 'auth') === 'oauth2' ? 'oauth2' : 'password';
  const inbound: Inbound = text(form, 'inbound') === 'pop3' ? 'pop3' : 'imap';
  const smtp = server(form, 'smtp', auth);
  const box = server(form, inbound, auth);
  const login = mailAuth(form, auth);
  const typed = login.type === 'oauth2' ? login.client_secret : smtp.password || box.password;
  if (!typed) return undefined;
  const leave = { leave_on_server: form.get('pop3_leave') === 'on' };
  return {
    from: text(form, 'from'),
    auth: login,
    smtp,
    ...(inbound === 'pop3' ? { pop3: { ...box, ...leave } } : { imap: box }),
  };
}

/** A plugin's two secrets; on an edit either may be left empty to keep it. */
function pluginCredentials(form: FormData) {
  const secrets = {
    signing_secret: String(form.get('signing_secret') ?? ''),
    webhook_secret: String(form.get('webhook_secret') ?? ''),
  };
  const typed = Object.entries(secrets).filter(([, value]) => value);
  return typed.length > 0 ? Object.fromEntries(typed) : undefined;
}

/** Kavenegar's key and line go together; an empty key keeps both. */
function smsCredentials(form: FormData) {
  const apiKey = String(form.get('api_key') ?? '').trim();
  return apiKey ? { api_key: apiKey, line_number: text(form, 'line_number') } : undefined;
}

/** Bot token, mail settings, plugin secrets, an SMS key and line or an SMS panel's definition;
 * `undefined` when an edit leaves them empty, null when they cannot be sent. */
export function credentialsOf(form: FormData, provider: Provider) {
  if (provider === 'email') return mailCredentials(form);
  if (provider === 'plugin') return pluginCredentials(form);
  if (provider === 'kavenegar') return smsCredentials(form);
  if (provider === 'sms_http') return smsPanelCredentials(form);
  const token = text(form, 'token');
  return token ? { token } : undefined;
}

const STEPS = new Set(['dns', 'connect', 'tls', 'auth', 'mailbox', 'token']);
const SCOPES: Record<string, string> = {
  smtp: 'SMTP',
  imap: 'IMAP',
  pop3: 'POP3',
  oauth2: 'OAuth2',
};
const TLS_DETAILS = new Set(['implicit', 'starttls', 'none']);

const PLUGIN_CHECKS = new Set(['plugin.health', 'plugin.capabilities']);
const PLUGIN_DETAILS = new Set(['unreachable', 'refused', 'failed', 'invalid', 'down']);

/** A plugin check's fixed detail word (or `missing:a,b`) as a sentence. */
export function pluginDetail(detail: string, t: Translate): string {
  if (detail.startsWith('missing:'))
    return t('plugins.check.missing', { capabilities: detail.slice(8).split(',').join(', ') });
  return PLUGIN_DETAILS.has(detail) ? t(`plugins.check.${detail}` as MessageKey) : detail;
}

/** `IMAP · Sign-in` for an email step check (`imap.auth`); other checks keep their name. */
export function checkLabel(check: TestCheck, t: Translate): string {
  if (PLUGIN_CHECKS.has(check.name)) return t(`channels.admin.check.${check.name}` as MessageKey);
  const [scope = '', name = ''] = check.name.split('.');
  if (!SCOPES[scope] || !STEPS.has(name)) return check.name;
  return `${SCOPES[scope]} · ${t(`channels.admin.step.${name}` as MessageKey)}`;
}

/** The TLS step's mode or a plugin check's failure in words; any other detail as given. */
export function checkDetail(check: TestCheck, t: Translate): string | undefined {
  if (check.detail && PLUGIN_CHECKS.has(check.name)) return pluginDetail(check.detail, t);
  if (check.detail && check.name.endsWith('.tls') && TLS_DETAILS.has(check.detail))
    return t(`channels.admin.tls.${check.detail}` as MessageKey);
  return check.detail;
}

/** Email and Kavenegar always poll and a plugin account always receives by webhook; bots pick;
 * an SMS panel sends none (its definition decides). */
function modeOf(form: FormData, provider: Provider) {
  if (provider === 'sms_http') return {};
  const mode = FIXED_MODE[provider] ?? (text(form, 'mode') === 'polling' ? 'polling' : 'webhook');
  return { mode };
}

/** POST body; null when a field the API needs is missing. */
export function createBody(form: FormData) {
  const provider = text(form, 'provider') as Provider;
  if (!CREATABLE.includes(provider)) return null;
  const credentials = credentialsOf(form, provider);
  if (!credentials) return null;
  const plugin = provider === 'plugin' ? { plugin_id: text(form, 'plugin_id') } : {};
  return {
    provider,
    ...plugin,
    display_name: text(form, 'display_name'),
    ...modeOf(form, provider),
    credentials,
  };
}

/** PUT body (a new pending version); an empty credential keeps the latest one; null when the
 * credentials typed cannot be sent. */
export function updateBody(form: FormData, provider: Provider) {
  const credentials = credentialsOf(form, provider);
  if (credentials === null) return null;
  return {
    display_name: text(form, 'display_name'),
    ...(fixedMode(provider) ? {} : modeOf(form, provider)),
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

/** The alias a plugin developer needs: the last segment of the webhook path (base64url). */
export const pluginAlias = (account: ChannelAccount) =>
  account.webhook_path?.split('/').at(-1) ?? null;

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
  'PLUGIN_NOT_FOUND',
  'PLUGIN_NOT_ENABLED',
  'PLUGIN_ADAPTER_MISSING',
  'MODE_NOT_SUPPORTED',
  'URL_NOT_ALLOWED',
]);

export function accountOutcomeMessage(outcome: AccountOutcome, t: Translate): string {
  if (outcome.ok) return t(outcome.message, outcome.values);
  if (outcome.code === 'AUTHZ_DENIED') return t('common.forbidden');
  if (outcome.code === 'TEST_FAILED') return t('channels.admin.done.testFailed', outcome.values);
  if (outcome.code === 'TEST_PENDING') return t('channels.admin.done.testPending', outcome.values);
  if (!PROBLEMS.has(outcome.code)) return t(problemKey({}, { code: outcome.code }));
  return t(`channels.admin.problem.${outcome.code}` as MessageKey);
}
