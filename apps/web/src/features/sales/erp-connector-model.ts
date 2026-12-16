// ERP connector page (T-509): the API's view of the tenant's connector, the form's body (the
// definition is edited as JSON; secrets are write-only and only non-empty ones are sent) and the
// text of a health detail or a test result. The API checks everything again.
import type { MessageKey, Translate } from '@lavin/i18n';

export const ERP_SECRETS = ['api_key', 'username', 'password'] as const;
export type ErpSecret = (typeof ERP_SECRETS)[number];
type Entity = 'customer' | 'product' | 'invoice';

export interface ErpConnectorState {
  enabled: boolean;
  interval_minutes: number;
  health: 'unknown' | 'up' | 'down';
  health_detail: string | null;
  checked_at: string | null;
  synced_at: string | null;
  failures: number;
  retry_at: string | null;
}

export interface ErpConnectorView {
  connector: ErpConnectorState | null;
  definition: (Record<string, unknown> & { secrets_set: ErpSecret[] }) | null;
  records: Record<Entity, number>;
}

export type ErpConnectorTest =
  { ok: true; items: Partial<Record<Entity, number>> } | { ok: false; detail: string };

/** A starting point: the admin replaces addresses and paths with those of their Service Manager. */
export const SAMPLE_DEFINITION = {
  auth: {
    mode: 'login',
    request: {
      method: 'POST',
      url: 'https://erp.example.com/Services/Login',
      body: { format: 'json', fields: { username: '{username}', password: '{password}' } },
    },
    session: { from: 'cookie' },
    header: { name: 'Cookie', value: '{session}' },
  },
  customer: {
    request: { method: 'GET', url: 'https://erp.example.com/Services/Customers?page={page}' },
    items: 'items',
    paging: { size: 100 },
    fields: { id: 'ID', name: 'Name', code: 'Code', phone: 'Mobile' },
  },
  product: {
    request: { method: 'GET', url: 'https://erp.example.com/Services/Products' },
    items: 'items',
    fields: { id: 'ID', name: 'Title', code: 'Code', price: 'Price', currency: 'Currency' },
  },
  invoice: {
    request: {
      method: 'POST',
      url: 'https://erp.example.com/Services/Sales.svc',
      headers: { SOAPAction: 'GetInvoices' },
      body: { format: 'xml', text: '<Envelope><Body><GetInvoices/></Body></Envelope>' },
    },
    answer: 'xml',
    items: 'Envelope.Body.GetInvoicesResult.Invoice',
    fields: { id: 'ID', number: 'Number', customer_id: 'CustomerID', status: 'State' },
  },
  // T-553: sent once per won deal after a sales manager's approval.
  write: {
    customer: {
      request: {
        method: 'POST',
        url: 'https://erp.example.com/Services/Customers',
        body: { format: 'json', fields: { Name: '{name}', Mobile: '{phone}', Email: '{email}' } },
      },
      id: 'Result.ID',
    },
    proforma: {
      request: {
        method: 'POST',
        url: 'https://erp.example.com/Services/Proformas',
        body: {
          format: 'json',
          fields: {
            CustomerID: '{customer_id}',
            Reference: '{reference}',
            Date: '{date}',
            Items: '{lines}',
          },
        },
      },
      id: 'Result.ID',
      number: 'Result.Number',
      line: {
        format: 'json',
        fields: {
          ProductID: '{product_id}',
          Quantity: '{quantity:number}',
          UnitPrice: '{unit_price:number}',
          Discount: '{discount_percent:number}',
        },
      },
    },
  },
};

/** The stored definition (without the names of its secrets), or the sample. */
export function definitionText(view: ErpConnectorView): string {
  if (!view.definition) return JSON.stringify(SAMPLE_DEFINITION, null, 2);
  const { secrets_set: _secrets, ...definition } = view.definition;
  return JSON.stringify(definition, null, 2);
}

export interface ErpForm {
  enabled: boolean;
  interval: string;
  definition: string;
  secrets: Partial<Record<ErpSecret, string>>;
}

/** The PUT body, or null when the definition is not a JSON object or the interval no number. */
export function erpBody(form: ErpForm) {
  let definition: unknown;
  try {
    definition = JSON.parse(form.definition);
  } catch {
    return null;
  }
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) return null;
  const interval = Number(form.interval);
  if (!Number.isInteger(interval)) return null;
  const secrets = Object.fromEntries(
    ERP_SECRETS.flatMap((name) => {
      const value = form.secrets[name]?.trim();
      return value ? [[name, value]] : [];
    }),
  );
  return { enabled: form.enabled, interval_minutes: interval, definition, secrets };
}

export function healthKey(state: ErpConnectorState | null): MessageKey {
  if (!state) return 'erpConnector.health.none';
  return `erpConnector.health.${state.health}`;
}

const REASONS = new Set([
  'unreachable',
  'address_not_allowed',
  'template',
  'no_items',
  'item_without_id',
  'no_session',
  'too_many_pages',
  'unknown',
]);

/** A health or test detail (`customer failed: 401`, `definition_missing` …) as text. */
export function detailText(detail: string, t: Translate): string {
  if (detail === 'definition_missing') return t('erpConnector.detail.definitionMissing');
  const failed = /^(login|customer|product|invoice) failed(?:: (.+))?$/.exec(detail);
  if (!failed) return detail;
  const code = (failed[2] ?? 'unknown').replace(/\s+/g, '_');
  const reason = /^\d{3}(_\w+)?$/.test(code)
    ? t('erpConnector.reason.http', { status: Number(code.slice(0, 3)) })
    : REASONS.has(code)
      ? t(`erpConnector.reason.${code}` as MessageKey)
      : code;
  return t('erpConnector.detail.step', {
    step: t(`erpConnector.step.${failed[1]}` as MessageKey),
    reason,
  });
}

export function testText(result: ErpConnectorTest, t: Translate) {
  if (!result.ok) return t('erpConnector.test.failed', { detail: detailText(result.detail, t) });
  const count = (entity: Entity) => result.items[entity] ?? '—';
  return t('erpConnector.test.ok', {
    customer: count('customer'),
    product: count('product'),
    invoice: count('invoice'),
  });
}
