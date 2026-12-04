// Test-and-activate (ADR-005 §Channel 6–7, AT-14): runs a pending account version's credentials
// through its connector and returns the capability matrix it earned. A capability is verified only by
// a check that exercised it: the login (`connect`) verifies the inbound path the driver uses
// (webhook/polling); `text` needs a real test message to `recipient`. Everything else the driver
// offers stays `supported` but unverified, i.e. off. Results never carry the credential.
import type { Dispatcher } from 'undici';
import { botConnector, channelPostCheck } from './bot-connector.ts';
import type { CapabilityMatrix, ChannelConnector } from './connector.ts';
import { emailSettingsSchema } from './email/account.ts';
import { emailConnector, type MailSender } from './email/connector.ts';

export const TESTABLE_PROVIDERS = ['bale', 'telegram', 'email'] as const;
export type TestableProvider = (typeof TESTABLE_PROVIDERS)[number];

export interface ConnectionTest {
  provider: TestableProvider;
  /** The raw secret: Bale bot token, or the email settings JSON. */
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

function connectorFor(test: ConnectionTest): ChannelConnector | null {
  if (test.provider !== 'email') {
    return botConnector({
      provider: test.provider,
      token: test.credential,
      baseUrl: test.baseUrl,
      dispatcher: test.dispatcher,
    });
  }
  const settings = emailSettingsSchema.safeParse(parseJson(test.credential));
  if (!settings.success) return null;
  const account = {
    id: '',
    tenantId: '',
    alias: '',
    settings: settings.data,
    unsubscribeKey: '',
    capabilities: {},
  };
  return emailConnector(account, test.sender);
}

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
  if (test.provider === 'email') return { name: 'channel_post', ok: false, detail: 'not a bot' };
  const result = await channelPostCheck({
    provider: test.provider,
    token: test.credential,
    baseUrl: test.baseUrl,
    dispatcher: test.dispatcher,
    channel,
  });
  return { name: 'channel_post', ...result };
}

function matrix(connector: ChannelConnector, checks: ConnectionCheck[], at: string) {
  const passed = new Set(checks.filter((check) => check.ok).map((check) => check.name));
  const result: CapabilityMatrix = {};
  for (const capability of connector.listCapabilities()) {
    const verified = INBOUND.has(capability) ? passed.has('connect') : passed.has(capability);
    result[capability] = { supported: true, verified_at: verified ? at : null };
  }
  return result;
}

export async function testConnection(test: ConnectionTest): Promise<ConnectionTestResult> {
  const started = Date.now();
  const connector = connectorFor(test);
  if (!connector) {
    const checks = [{ name: 'settings', ok: false, detail: 'credential format invalid' }];
    return { ok: false, latency_ms: 0, checks, capabilities: {} };
  }
  const health = await connector.health();
  const checks: ConnectionCheck[] = [
    { name: 'connect', ok: health.up, ...(health.detail ? { detail: health.detail } : {}) },
  ];
  if (health.up && test.recipient)
    checks.push(...(await recipientChecks(connector, test.recipient)));
  if (health.up && test.channel) checks.push(await channelCheck(test, test.channel));
  return {
    ok: checks.every((check) => check.ok),
    latency_ms: Date.now() - started,
    checks,
    capabilities: matrix(connector, checks, new Date().toISOString()),
  };
}
