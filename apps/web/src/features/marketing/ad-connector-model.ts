// Ad platform connectors page (T-508): the API's view of each ad account's connector, the form's
// body (the definition is edited as JSON; secrets are write-only and only non-empty ones are sent)
// and the text of a health detail or a test result. The API checks everything again.
import type { MessageKey, Translate } from '@lavin/i18n';

export const AD_SECRETS = ['api_key', 'username', 'password'] as const;
export type AdSecret = (typeof AD_SECRETS)[number];

export interface AdConnectorState {
  enabled: boolean;
  health: 'unknown' | 'up' | 'down';
  health_detail: string | null;
  checked_at: string | null;
  pulled_at: string | null;
  synced_through: string | null;
  failures: number;
  retry_at: string | null;
}

export interface AdConnectorItem {
  id: string;
  platform: string;
  external_id: string;
  name: string;
  currency: string;
  connector: AdConnectorState | null;
  definition: (Record<string, unknown> & { secrets_set: AdSecret[] }) | null;
}

export type AdConnectorTest =
  | { ok: true; from: string; to: string; rows: number; unknown: number }
  | { ok: false; detail: string };

/** A starting point for a new connector; the admin replaces it with the platform's API. */
export const SAMPLE_DEFINITION = {
  request: {
    method: 'GET',
    url: 'https://ads.example.com/v1/report?account={account}&from={from}&to={to}',
    headers: { Authorization: 'Bearer {api_key}' },
  },
  items: 'data',
  fields: {
    ad_set_id: 'ad_group_id',
    day: 'date',
    spend: 'cost',
    impressions: 'impressions',
    clicks: 'clicks',
  },
  spend_unit: 'unit',
  lookback_days: 3,
};

/** The stored definition (without the names of its secrets), or the sample. */
export function definitionText(item: AdConnectorItem): string {
  if (!item.definition) return JSON.stringify(SAMPLE_DEFINITION, null, 2);
  const { secrets_set: _secrets, ...definition } = item.definition;
  return JSON.stringify(definition, null, 2);
}

export interface ConnectorForm {
  enabled: boolean;
  definition: string;
  secrets: Partial<Record<AdSecret, string>>;
}

/** The PUT body, or null when the definition is not a JSON object. */
export function connectorBody(form: ConnectorForm) {
  let definition: unknown;
  try {
    definition = JSON.parse(form.definition);
  } catch {
    return null;
  }
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) return null;
  const secrets = Object.fromEntries(
    AD_SECRETS.flatMap((name) => {
      const value = form.secrets[name]?.trim();
      return value ? [[name, value]] : [];
    }),
  );
  return { enabled: form.enabled, definition, secrets };
}

export function healthKey(state: AdConnectorState | null): MessageKey {
  if (!state) return 'adConnectors.health.none';
  return `adConnectors.health.${state.health}`;
}

const DETAILS = new Set([
  'unreachable',
  'address_not_allowed',
  'definition_missing',
  'invalid_answer',
  'template',
  'too_many_rows',
  'currency_mismatch',
]);

/** A health or test detail code as text (unknown codes as they are). */
export function detailText(detail: string, t: Translate): string {
  if (DETAILS.has(detail)) return t(`adConnectors.detail.${detail}` as MessageKey);
  if (/^\d{3}$/.test(detail)) return t('adConnectors.detail.http', { status: Number(detail) });
  const unknown = /^unknown_ad_sets:(\d+)$/.exec(detail);
  if (unknown) return t('adConnectors.detail.unknownSets', { count: Number(unknown[1]) });
  const row = /^invalid_answer:([\w-]*):(\w+)$/.exec(detail);
  if (row) return t('adConnectors.detail.invalidRow', { column: row[1] ?? '', code: row[2] ?? '' });
  return detail;
}

export function testText(result: AdConnectorTest, t: Translate, day: (iso: string) => string) {
  if (!result.ok) return t('adConnectors.test.failed', { detail: detailText(result.detail, t) });
  const { rows, unknown } = result;
  return t('adConnectors.test.ok', { rows, unknown, from: day(result.from), to: day(result.to) });
}
