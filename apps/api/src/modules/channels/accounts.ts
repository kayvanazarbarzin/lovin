// Channel account rows and versions (T-202, ADR-005 §Channel 7). Reads are scoped with scopeFilter;
// every write runs in the caller's transaction together with its audit row and its
// `channel.account.changed.v1` event. Credentials only enter here to be sealed into a per-version
// secret; nothing below returns, audits or emits them.
import { randomBytes } from 'node:crypto';
import { scopeFilter, type Access } from '@lavin/authz';
import type { CapabilityMatrix } from '@lavin/channel-gateway';
import type { Queryable } from '@lavin/events';
import { storeSecret, type Kek } from '@lavin/settings';
import type { ClientBase } from 'pg';
import { recordChange, type Actor } from './changes.ts';

export const VIEW = 'channels.account.view';
export const CONFIGURE = 'channels.account.configure';

export interface AccountRow {
  id: string;
  tenant_id: string;
  provider:
    'bale' | 'rubika' | 'telegram' | 'email' | 'webchat' | 'plugin' | 'kavenegar' | 'sms_http';
  alias: string;
  display_name: string;
  mode: 'webhook' | 'polling';
  status: 'active' | 'disabled' | 'degraded';
  health: 'unknown' | 'up' | 'down';
  capabilities: CapabilityMatrix;
  config_version: number;
  credential_fingerprint: string | null;
  pending_version: number | null;
  /** Set exactly for `provider = 'plugin'` (T-548). */
  plugin_id: string | null;
}

const COLUMNS = `a.id, a.tenant_id, a.provider, a.alias, a.display_name, a.mode, a.status, a.health,
  a.capabilities, a.config_version, a.plugin_id, c.fingerprint AS credential_fingerprint,
  (SELECT max(v.version) FROM chnl.account_version v
    WHERE v.account_id = a.id AND v.state = 'pending') AS pending_version`;
const FROM = 'chnl.account a LEFT JOIN conf.secret_ref c ON c.id = a.credential_ref';

function scope(access: Access, permission: string, firstParameter: number) {
  return scopeFilter(access, permission, {
    columns: { tenant: 'a.tenant_id', businessUnit: 'a.business_unit_id' },
    firstParameter,
  });
}

export async function listAccounts(db: Queryable, access: Access) {
  const filter = scope(access, VIEW, 1);
  const { rows } = await db.query<AccountRow>(
    `SELECT ${COLUMNS} FROM ${FROM} WHERE ${filter.text} ORDER BY a.display_name, a.id`,
    filter.values,
  );
  return rows;
}

/** One account in the caller's scope for `permission`; `lock` holds it for a version change. */
export async function findAccount(
  db: Queryable,
  input: { access: Access; id: string; permission: string; lock?: boolean },
) {
  const filter = scope(input.access, input.permission, 2);
  const { rows } = await db.query<AccountRow>(
    `SELECT ${COLUMNS} FROM ${FROM} WHERE a.id = $1 AND ${filter.text}
      ${input.lock ? 'FOR UPDATE OF a' : ''}`,
    [input.id, ...filter.values],
  );
  return rows[0];
}

export interface VersionInput {
  display_name: string;
  mode: 'webhook' | 'polling';
  /** Raw secret; omitted = keep the latest version's credential. */
  credential?: string;
}

async function credentialRef(tx: ClientBase, kek: Kek, account: AccountRow, input: VersionInput) {
  const next = await nextVersion(tx, account.id);
  if (input.credential !== undefined) {
    const name = `chnl.account.${account.id}.v${next}`;
    await storeSecret(tx, kek, { tenantId: account.tenant_id, name }, input.credential);
    const { rows } = await tx.query<{ id: string }>(
      'SELECT id FROM conf.secret_ref WHERE tenant_id = $1 AND name = $2',
      [account.tenant_id, name],
    );
    return { next, ref: rows[0]?.id };
  }
  const { rows } = await tx.query<{ credential_ref: string }>(
    `SELECT credential_ref FROM chnl.account_version WHERE account_id = $1
      ORDER BY version DESC LIMIT 1`,
    [account.id],
  );
  return { next, ref: rows[0]?.credential_ref };
}

async function nextVersion(tx: ClientBase, accountId: string) {
  const { rows } = await tx.query<{ next: number }>(
    'SELECT coalesce(max(version), 0) + 1 AS next FROM chnl.account_version WHERE account_id = $1',
    [accountId],
  );
  return rows[0]?.next ?? 1;
}

/** New `pending` version; an older untested pending version is retired as `failed`. */
export async function addVersion(
  tx: ClientBase,
  context: { actor: Actor; kek: Kek; account: AccountRow },
  input: VersionInput,
) {
  const { actor, kek, account } = context;
  const { next, ref } = await credentialRef(tx, kek, account, input);
  if (!ref) throw new Error('channel account version has no credential');
  await tx.query(
    `UPDATE chnl.account_version SET state = 'failed', test_result = '{"ok":false,"replaced":true}'
      WHERE account_id = $1 AND state = 'pending'`,
    [account.id],
  );
  await tx.query(
    `INSERT INTO chnl.account_version (tenant_id, account_id, version, display_name, mode,
       credential_ref, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [account.tenant_id, account.id, next, input.display_name, input.mode, ref, actor.actorId],
  );
  await recordChange(tx, actor, { account, version: next, change: 'version_added' });
  return next;
}

export interface NewAccount extends VersionInput {
  provider: AccountRow['provider'];
  credential: string;
  business_unit_id?: string | undefined;
  plugin_id?: string | undefined;
  /** The plugin's webhook secret (T-551); other providers get a generated one. */
  webhook_secret?: string | undefined;
}

/** Seals the account's inbound secret; a new value replaces the stored one at once (T-551: Lavin
 * cannot test the plugin → Lavin direction, so this secret has no versions). */
export async function storeInboundSecret(
  tx: ClientBase,
  kek: Kek,
  input: { tenantId: string; accountId: string; secret: string },
) {
  const name = `chnl.account.${input.accountId}.inbound`;
  await storeSecret(tx, kek, { tenantId: input.tenantId, name }, input.secret);
  await tx.query(
    `UPDATE chnl.account SET webhook_secret_ref =
       (SELECT id FROM conf.secret_ref WHERE tenant_id = $1 AND name = $2) WHERE id = $3`,
    [input.tenantId, name, input.accountId],
  );
}

/** Disabled account + its inbound secret (webhook token / unsubscribe key) + pending version 1. */
export async function createAccount(
  tx: ClientBase,
  context: { actor: Actor; kek: Kek },
  input: NewAccount,
) {
  const { actor, kek } = context;
  const tenantId = actor.access.tenantId;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO chnl.account (tenant_id, provider, alias, display_name, mode, status,
       business_unit_id, config_version, plugin_id)
     VALUES ($1, $2, $3, $4, $5, 'disabled', $6, 0, $7) RETURNING id`,
    [
      tenantId,
      input.provider,
      randomBytes(32).toString('base64url'),
      input.display_name,
      input.mode,
      input.business_unit_id ?? null,
      input.plugin_id ?? null,
    ],
  );
  const id = rows[0]?.id ?? '';
  const secret = input.webhook_secret ?? randomBytes(32).toString('base64url');
  await storeInboundSecret(tx, kek, { tenantId, accountId: id, secret });
  const account = await findAccount(tx, { access: actor.access, id, permission: CONFIGURE });
  if (!account) throw new Error('created channel account not readable');
  await addVersion(tx, { actor, kek, account }, input);
  return id;
}
