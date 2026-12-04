// Test-and-activate (ADR-005 §Channel 6–7, AT-14): runs a pending account version's credentials
// through its connector and returns the capability matrix it earned. A capability is verified only by
// a check that exercised it: the login (`connect`) verifies the inbound path the driver uses
// (webhook/polling); `text` needs a real test message to `recipient`. Everything else the driver
// offers stays `supported` but unverified, i.e. off. Results never carry the credential.
import type { Dispatcher } from 'undici';
import { botConnector } from './bot-connector.ts';
import type { CapabilityMatrix, ChannelConnector } from './connector.ts';
import { emailSettingsSchema } from './email/account.ts';
import { emailConnector, type MailSender } from './email/connector.ts';

export const TESTABLE_PROVIDERS = ['bale', 'telegram', 'email'] as const;
export type TestableProvider = (typeof TESTABLE_PROVIDERS)[number];

export interface ConnectionTest {
  provider: TestableProvider;
  /** The raw secret: Bale bot token, or the email settings JSON. */
  credential: string;
  /** Chat id or address that receives one test message; without it `text` stays unverified. */
  recipient?: string;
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

async function textCheck(connector: ChannelConnector, recipient: string): Promise<ConnectionCheck> {
  try {
    await connector.sendText({ to: recipient, subject: 'Lavin', text: TEST_TEXT });
    return { name: 'text', ok: true };
  } catch (error) {
    // Connector errors name the method and the provider's reply, never the credential.
    return { name: 'text', ok: false, detail: (error as Error).message.slice(0, 200) };
  }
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
  if (health.up && test.recipient) checks.push(await textCheck(connector, test.recipient));
  return {
    ok: checks.every((check) => check.ok),
    latency_ms: Date.now() - started,
    checks,
    capabilities: matrix(connector, checks, new Date().toISOString()),
  };
}
