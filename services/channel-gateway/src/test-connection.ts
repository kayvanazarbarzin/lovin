// Test-and-activate (ADR-005 §Channel 6–7, AT-14): runs a pending account version's credentials
// through its connector and returns the capability matrix it earned. A capability is verified only by
// a check that exercised it: for a bot the login (`connect`) verifies the inbound path (webhook/
// polling); for email the inbound server's `<imap|pop3>.mailbox` step does, after a report of every
// protocol step (`email/probe.ts`, T-354); for Kavenegar SMS (T-531) reading the line's inbox does,
// for an admin-defined SMS panel one read of its inbox (polling) or its health request (webhook);
// `text` needs a real test message to `recipient`.
// Everything else the driver offers stays `supported` but unverified, i.e. off. Results never carry
// the credential.
import { normalizeIranPhone } from '@lavin/i18n';
import type { Dispatcher } from 'undici';
import { botConnector, channelPostCheck } from './bot-connector.ts';
import type { CapabilityMatrix, ChannelConnector } from './connector.ts';
import { emailSettingsSchema, type EmailSettings } from './email/account.ts';
import { emailConnector, type MailSender } from './email/connector.ts';
import type { TokenOptions } from './email/oauth2.ts';
import { probeEmail } from './email/probe.ts';
import { parseKavenegarCredentials } from './kavenegar/account.ts';
import { kavenegarApi } from './kavenegar/api.ts';
import { kavenegarConnector } from './kavenegar/connector.ts';
import { parseSmsHttpDefinition } from './sms-http/account.ts';
import { smsHttpConnector } from './sms-http/connector.ts';
import { readInbox } from './sms-http/poll.ts';

export const TESTABLE_PROVIDERS = ['bale', 'telegram', 'email', 'kavenegar', 'sms_http'] as const;
export type TestableProvider = (typeof TESTABLE_PROVIDERS)[number];

export interface ConnectionTest {
  provider: TestableProvider;
  /** The raw secret: Bale bot token, or the email or Kavenegar settings JSON. */
  credential: string;
  /** Chat id or address that receives one test message (and one test file where the driver
   * sends media); without it `text`/`media` stay unverified. */
  recipient?: string;
  /** Bot API channel (`@name` or id) the bot must administer to verify `channel_post` (AT-04). */
  channel?: string;
  /** Bot API base URL for this provider; default the public API. */
  baseUrl?: string;
  /** The tenant's proxy when the admin picked this provider. */
  dispatcher?: Dispatcher;
  sender?: MailSender;
  /** OAuth2 token service of email accounts; tests point it at a stub. */
  token?: TokenOptions;
  /** `host:port` entries an admin-defined SMS panel may reach on http or private addresses. */
  internalHosts?: readonly string[] | undefined;
}

export interface ConnectionCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  latency_ms: number;
  checks: ConnectionCheck[];
  capabilities: CapabilityMatrix;
}

const INBOUND = new Set(['webhook', 'polling']);
const TEST_TEXT = 'آزمون اتصال لاوین — Lavin connection test';

const unsavedAccount = (settings: EmailSettings) => ({
  id: '',
  tenantId: '',
  alias: '',
  settings,
  unsubscribeKey: '',
  capabilities: {},
});

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function attempt(name: string, run: () => Promise<unknown>): Promise<ConnectionCheck> {
  try {
    await run();
    return { name, ok: true };
  } catch (error) {
    // Connector errors name the method and the provider's reply, never the credential.
    return { name, ok: false, detail: (error as Error).message.slice(0, 200) };
  }
}

const TEST_FILE = {
  name: 'lavin-test.txt',
  contentType: 'text/plain',
  content: Buffer.from('Lavin'),
};

/** Real sends to the test recipient: text always, a small file where the driver sends media. */
async function recipientChecks(connector: ChannelConnector, recipient: string) {
  const checks = [
    await attempt('text', () =>
      connector.sendText({ to: recipient, subject: 'Lavin', text: TEST_TEXT }),
    ),
  ];
  if (connector.listCapabilities().includes('media'))
    checks.push(
      await attempt('media', () =>
        connector.sendMedia({ to: recipient, caption: TEST_TEXT, file: TEST_FILE }),
      ),
    );
  return checks;
}

async function channelCheck(test: ConnectionTest, channel: string): Promise<ConnectionCheck> {
  if (test.provider !== 'bale' && test.provider !== 'telegram')
    return { name: 'channel_post', ok: false, detail: 'not a bot' };
  const result = await channelPostCheck({
    provider: test.provider,
    token: test.credential,
    baseUrl: test.baseUrl,
    dispatcher: test.dispatcher,
    channel,
  });
  return { name: 'channel_post', ...result };
}

/** `inboundCheck` is the check whose pass verifies the driver's inbound path. */
function finish(
  connector: ChannelConnector,
  checks: ConnectionCheck[],
  started: number,
  inboundCheck: string,
): ConnectionTestResult {
  const at = new Date().toISOString();
  const passed = new Set(checks.filter((check) => check.ok).map((check) => check.name));
  const capabilities: CapabilityMatrix = {};
  for (const capability of connector.listCapabilities()) {
    const verified = passed.has(INBOUND.has(capability) ? inboundCheck : capability);
    capabilities[capability] = { supported: true, verified_at: verified ? at : null };
  }
  const ok = checks.every((check) => check.ok);
  return { ok, latency_ms: Date.now() - started, checks, capabilities };
}

async function testEmail(test: ConnectionTest, started: number): Promise<ConnectionTestResult> {
  const settings = emailSettingsSchema.safeParse(parseJson(test.credential));
  if (!settings.success) return invalidSettings();
  const { steps, inbound } = await probeEmail(settings.data, test.token);
  const connector = emailConnector(unsavedAccount(settings.data), test.sender);
  const checks: ConnectionCheck[] = [...steps];
  const smtpReady = steps.some((check) => check.name === 'smtp.auth' && check.ok);
  if (smtpReady && test.recipient)
    checks.push(...(await recipientChecks(connector, test.recipient)));
  return finish(connector, checks, started, `${inbound}.mailbox`);
}

const invalidSettings = (): ConnectionTestResult => ({
  ok: false,
  latency_ms: 0,
  checks: [{ name: 'settings', ok: false, detail: 'credential format invalid' }],
  capabilities: {},
});

/** `connect` = the key opens the account; `inbox` = one page of the line's read inbox (it changes
 * nothing), which verifies polling; a test SMS to `recipient` verifies `text`. */
async function testKavenegar(test: ConnectionTest, started: number): Promise<ConnectionTestResult> {
  const credentials = parseKavenegarCredentials(test.credential);
  if (!credentials) return invalidSettings();
  const api = kavenegarApi({ apiKey: credentials.api_key, baseUrl: test.baseUrl });
  const connector = kavenegarConnector({ credentials, baseUrl: test.baseUrl });
  const connect = await attempt('connect', () => api.info());
  const checks = [connect];
  if (connect.ok) checks.push(await attempt('inbox', () => api.read(credentials.line_number, 1)));
  if (connect.ok && test.recipient)
    checks.push(...(await recipientChecks(connector, normalizeIranPhone(test.recipient))));
  return finish(connector, checks, started, 'inbox');
}

async function testSmsHttp(test: ConnectionTest, started: number): Promise<ConnectionTestResult> {
  const definition = parseSmsHttpDefinition(test.credential);
  if (!definition) return invalidSettings();
  const options = { definition, internalHosts: test.internalHosts };
  const connector = smsHttpConnector(options);
  const connect = await attempt('connect', () => connector.connect());
  const checks = [connect];
  const polled = definition.inbound.mode === 'polling';
  if (connect.ok && polled)
    checks.push(await attempt('inbox', () => readInbox(definition, { ...options, cursor: null })));
  if (connect.ok && test.recipient)
    checks.push(...(await recipientChecks(connector, normalizeIranPhone(test.recipient))));
  return finish(connector, checks, started, polled ? 'inbox' : 'connect');
}

export async function testConnection(test: ConnectionTest): Promise<ConnectionTestResult> {
  const started = Date.now();
  if (test.provider === 'email') return testEmail(test, started);
  if (test.provider === 'kavenegar') return testKavenegar(test, started);
  if (test.provider === 'sms_http') return testSmsHttp(test, started);
  const connector = botConnector({
    provider: test.provider,
    token: test.credential,
    baseUrl: test.baseUrl,
    dispatcher: test.dispatcher,
  });
  const health = await connector.health();
  const checks: ConnectionCheck[] = [
    { name: 'connect', ok: health.up, ...(health.detail ? { detail: health.detail } : {}) },
  ];
  if (health.up && test.recipient)
    checks.push(...(await recipientChecks(connector, test.recipient)));
  if (health.up && test.channel) checks.push(await channelCheck(test, test.channel));
  return finish(connector, checks, started, 'connect');
}
