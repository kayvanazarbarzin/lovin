// Test actions of the channel, AI and meeting endpoints (T-350): the SSRF guard first (private
// addresses only for hosts on the operator's LAVIN_INTERNAL_HOSTS), then one GET that must answer.
// Reasons are short codes; a Bot API reason names its provider (`bale_private_address`).
import { checkOutboundUrl, probeStatus } from '@lavin/http';
import { botApiUrlsSchema, endpointUrl, ENDPOINT_TESTS, jitsiSchema } from '@lavin/settings';
import type { TestAction, TestResult } from './service.ts';

type Accept = (status: number) => boolean;
const anyAnswer: Accept = () => true;
const success: Accept = (status) => status >= 200 && status < 300;
const notError: Accept = (status) => status < 400;

async function reach(
  internalHosts: readonly string[],
  target: { url: string; path: string; accept: Accept },
): Promise<TestResult> {
  const guard = await checkOutboundUrl(target.url, { internalHosts });
  if (!guard.ok) return guard;
  const status = await probeStatus(target.url.replace(/\/+$/, '') + target.path);
  if (status === null) return { ok: false, reason: 'unreachable' };
  return target.accept(status) ? { ok: true } : { ok: false, reason: 'unexpected_answer' };
}

/** A test of a single-URL setting: `path` must answer with a status `accept` takes. */
function urlTest(internalHosts: readonly string[], path: string, accept: Accept): TestAction {
  return async ({ value }) => {
    const parsed = endpointUrl.safeParse(value);
    if (!parsed.success) return { ok: false, reason: 'invalid_value' };
    return reach(internalHosts, { url: parsed.data, path, accept });
  };
}

export function endpointTests(internalHosts: readonly string[]): Record<string, TestAction> {
  const botApi: TestAction = async ({ value }) => {
    const parsed = botApiUrlsSchema.safeParse(value);
    if (!parsed.success) return { ok: false, reason: 'invalid_value' };
    for (const [provider, url] of Object.entries(parsed.data)) {
      if (!url) continue;
      const result = await reach(internalHosts, { url, path: '', accept: anyAnswer });
      if (!result.ok) return { ok: false, reason: `${provider}_${result.reason}` };
    }
    return { ok: true };
  };
  const jitsi: TestAction = async ({ value }) => {
    const parsed = jitsiSchema.safeParse(value);
    if (!parsed.success) return { ok: false, reason: 'invalid_value' };
    return reach(internalHosts, { url: parsed.data.public_url, path: '', accept: notError });
  };
  return {
    [ENDPOINT_TESTS.botApi]: botApi,
    [ENDPOINT_TESTS.aiGateway]: urlTest(internalHosts, '/health/live', success),
    [ENDPOINT_TESTS.ollama]: urlTest(internalHosts, '/api/tags', success),
    [ENDPOINT_TESTS.vllm]: urlTest(internalHosts, '/models', success),
    [ENDPOINT_TESTS.jitsi]: jitsi,
  };
}
