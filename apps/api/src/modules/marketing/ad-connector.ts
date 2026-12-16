// Ad platform connectors (T-508, MKT-008): the system admin (`admin.integrations.manage`) defines,
// per ad account, one HTTP request that reads its daily figures (`adsHttpSchema`). The definition
// with its secrets is one encrypted secret, `mktg.ad_connector.<account id>`, written here and
// never returned: the view carries the definition without secrets and the names of the secrets
// set. A save keeps stored secrets the body leaves out only while the request's origin stays the
// same (a stored key never goes to a new host without being typed again), and resets the pull
// state, so a fixed definition is pulled on the worker's next pass.
import { scopeFilter, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import {
  ADS_SECRETS,
  adsHttpSchema,
  parseAdsHttpDefinition,
  readSecret,
  storeSecret,
  type AdsHttpDefinition,
  type AdsHttpTemplate,
  type Kek,
} from '@lavin/settings';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import type { AdAccountRow } from './ads.ts';
import type { Actor } from './records.ts';

export const CONFIGURE = 'admin.integrations.manage';

/** As read through `json_build_object`: instants and the day are text. */
export interface ConnectorState {
  enabled: boolean;
  health: 'unknown' | 'up' | 'down';
  health_detail: string | null;
  checked_at: string | null;
  pulled_at: string | null;
  synced_through: string | null;
  failures: number;
  retry_at: string | null;
}

export type ConnectorAccount = AdAccountRow & { connector: ConnectorState | null };

export const secretName = (accountId: string) => `mktg.ad_connector.${accountId}`;

/** Scheme, host and port of a request URL (fixed text: placeholders sit only after the origin). */
const originOf = (url: string) => URL.parse(url.replace(/\{[^}]*\}/g, 'x'))?.origin ?? url;

const COLUMNS = `a.id, a.business_unit_id, a.platform, a.external_id, a.name, a.currency,
  a.utm_source, a.created_by, a.created_at,
  CASE WHEN c.ad_account_id IS NULL THEN NULL ELSE json_build_object('enabled', c.enabled,
    'health', c.health, 'health_detail', c.health_detail, 'checked_at', c.checked_at,
    'pulled_at', c.pulled_at, 'synced_through', c.synced_through, 'failures', c.failures,
    'retry_at', c.retry_at) END AS connector`;

/** Accounts the caller may configure, with their connector state (or one by id). */
export async function connectorAccounts(db: Queryable, access: Access, id?: string) {
  const scope = scopeFilter(access, CONFIGURE, {
    columns: { tenant: 'a.tenant_id' },
    firstParameter: 2,
  });
  const { rows } = await db.query<ConnectorAccount>(
    `SELECT ${COLUMNS} FROM mktg.ad_account a
       LEFT JOIN mktg.ad_connector c ON c.ad_account_id = a.id
      WHERE ($1::uuid IS NULL OR a.id = $1) AND ${scope.text}
      ORDER BY a.platform, a.name, a.id`,
    [id ?? null, ...scope.values],
  );
  return rows;
}

/** The stored definition of an account's connector; null when none or unreadable. */
export async function storedDefinition(
  db: Queryable,
  kek: Kek,
  account: { tenantId: string; id: string },
): Promise<AdsHttpDefinition | null> {
  const text = await readSecret(db, kek, {
    tenantId: account.tenantId,
    name: secretName(account.id),
  });
  return text ? parseAdsHttpDefinition(text) : null;
}

export interface ConnectorInput {
  enabled: boolean;
  /** The definition without secrets, and the secrets to set (others stay as stored). */
  definition: AdsHttpTemplate;
  secrets: AdsHttpDefinition['secrets'];
}

/** The switch, and a pull state reset so the worker reads the new definition on its next pass. */
async function upsertState(
  tx: ClientBase,
  input: { actor: Actor; account: AdAccountRow; enabled: boolean },
) {
  await tx.query(
    `INSERT INTO mktg.ad_connector (ad_account_id, tenant_id, enabled, updated_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (ad_account_id) DO UPDATE SET enabled = EXCLUDED.enabled, health = 'unknown',
       health_detail = NULL, failures = 0, retry_at = NULL, pulled_at = NULL,
       updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [input.account.id, input.actor.access.tenantId, input.enabled, input.actor.actorId],
  );
}

/** Saves the connector; returns the issues when the merged definition is not valid. */
export async function saveConnector(
  tx: ClientBase,
  kek: Kek,
  input: { actor: Actor; account: AdAccountRow; body: ConnectorInput },
) {
  const { actor, account, body } = input;
  const tenantId = actor.access.tenantId;
  const stored = await storedDefinition(tx, kek, { tenantId, id: account.id });
  const sameHost = stored && originOf(stored.request.url) === originOf(body.definition.request.url);
  const kept = sameHost ? stored.secrets : {};
  const merged = { ...body.definition, secrets: { ...kept, ...body.secrets } };
  const parsed = adsHttpSchema.safeParse(merged);
  if (!parsed.success) return { issues: parsed.error.issues };
  await storeSecret(
    tx,
    kek,
    { tenantId, name: secretName(account.id) },
    JSON.stringify(parsed.data),
  );
  await upsertState(tx, { actor, account, enabled: body.enabled });
  await writeAudit(tx, {
    tenant_id: tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: 'marketing.ad_connector.configure',
    entity_type: 'marketing.ad_connector',
    entity_id: account.id,
    changes: {
      enabled: body.enabled,
      origin: originOf(parsed.data.request.url),
      secrets_set: Object.keys(body.secrets),
    },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  return { definition: parsed.data };
}

/** The definition as shown: secrets replaced by the names of those set. */
export function definitionView(definition: AdsHttpDefinition | null) {
  if (!definition) return null;
  const { secrets, ...rest } = definition;
  return { ...rest, secrets_set: ADS_SECRETS.filter((name) => secrets[name] !== undefined) };
}
