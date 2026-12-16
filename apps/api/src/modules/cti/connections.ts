// PBX connection rows and versions (T-219, CTI-001, AT-14). Reads are scoped with scopeFilter; every
// write runs in the caller's transaction with its audit row and `cti.connection.changed.v1` event.
// AMI accounts only enter here to be sealed into per-version secrets; nothing below returns them.
// T-551: a plugin connection's secrets are sealed as they are (the shared HMAC secrets).
import { scopeFilter, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import { storeSecret, type Kek } from '@lavin/settings';
import type { ClientBase } from 'pg';
import { recordChange, type Actor } from './connection-changes.ts';
import type { ConnectionConfig } from './connection-schema.ts';

export const CONFIGURE = 'cti.connection.configure';

export interface ConnectionRow extends ConnectionConfig {
  id: string;
  tenant_id: string;
  name: string;
  driver: string;
  status: 'connected' | 'disconnected' | 'disabled' | 'error';
  business_unit_id: string | null;
  has_control_account: boolean;
  config_version: number;
  pending_version: number | null;
  plugin_id: string | null;
  /** Verified by the active version's test (plugin connections). */
  capabilities: string[] | null;
}

const COLUMNS = `c.id, c.tenant_id, c.name, c.driver, c.status, c.host, c.port, c.tls, c.timezone,
  c.inbound_contexts, c.outbound_context, c.business_unit_id, c.config_version,
  c.control_cred_ref IS NOT NULL AS has_control_account, c.plugin_id,
  (SELECT ARRAY(SELECT jsonb_array_elements_text(v.test_result->'capabilities'))
     FROM call.pbx_connection_version v
    WHERE v.connection_id = c.id AND v.version = c.config_version
      AND jsonb_typeof(v.test_result->'capabilities') = 'array') AS capabilities,
  (SELECT max(v.version) FROM call.pbx_connection_version v
    WHERE v.connection_id = c.id AND v.state = 'pending') AS pending_version`;

function scope(access: Access, firstParameter: number) {
  return scopeFilter(access, CONFIGURE, {
    columns: { tenant: 'c.tenant_id', businessUnit: 'c.business_unit_id' },
    firstParameter,
  });
}

export async function listConnections(db: Queryable, access: Access) {
  const filter = scope(access, 1);
  const { rows } = await db.query<ConnectionRow>(
    `SELECT ${COLUMNS} FROM call.pbx_connection c WHERE ${filter.text} ORDER BY c.name, c.id`,
    filter.values,
  );
  return rows;
}

/** One connection in the caller's configure scope; `lock` holds it for a change. */
export async function findConnection(
  db: Queryable,
  input: { access: Access; id: string; lock?: boolean },
) {
  const filter = scope(input.access, 2);
  const { rows } = await db.query<ConnectionRow>(
    `SELECT ${COLUMNS} FROM call.pbx_connection c WHERE c.id = $1 AND ${filter.text}
      ${input.lock ? 'FOR UPDATE OF c' : ''}`,
    [input.id, ...filter.values],
  );
  return rows[0];
}

/** Seals one secret text: an AMI account as JSON `{username, secret}`, a plugin secret as is. */
async function sealValue(
  tx: ClientBase,
  kek: Kek,
  input: { tenantId: string; name: string; value: string },
) {
  const { tenantId, name, value } = input;
  await storeSecret(tx, kek, { tenantId, name }, value);
  const { rows } = await tx.query<{ id: string }>(
    'SELECT id FROM conf.secret_ref WHERE tenant_id = $1 AND name = $2',
    [tenantId, name],
  );
  return rows[0]?.id ?? null;
}

export interface VersionInput extends ConnectionConfig {
  /** Secret texts in the form the gateway reads; omitted keeps the active one. */
  events?: string | undefined;
  /** null removes the control secret. */
  control?: string | null | undefined;
}

/** Credential refs of the active configuration; before the first activation, of the newest version. */
async function currentRefs(tx: ClientBase, connection: ConnectionRow) {
  const { rows } = await tx.query<{ events: string | null; control: string | null }>(
    connection.config_version > 0
      ? `SELECT events_cred_ref AS events, control_cred_ref AS control
           FROM call.pbx_connection WHERE id = $1`
      : `SELECT events_cred_ref AS events, control_cred_ref AS control
           FROM call.pbx_connection_version WHERE connection_id = $1 ORDER BY version DESC LIMIT 1`,
    [connection.id],
  );
  return rows[0] ?? { events: null, control: null };
}

async function credentialRefs(
  tx: ClientBase,
  context: { kek: Kek; connection: ConnectionRow; next: number },
  input: VersionInput,
) {
  const { kek, connection, next } = context;
  const current = await currentRefs(tx, connection);
  const seal = (kind: string, value: string) =>
    sealValue(tx, kek, {
      tenantId: connection.tenant_id,
      name: `cti.pbx.${connection.id}.v${next}.${kind}`,
      value,
    });
  const events = input.events ? await seal('events', input.events) : current.events;
  const control =
    input.control === null
      ? null
      : input.control
        ? await seal('control', input.control)
        : current.control;
  return { events, control };
}

async function nextVersion(tx: ClientBase, connectionId: string) {
  const { rows } = await tx.query<{ next: number }>(
    `SELECT coalesce(max(version), 0) + 1 AS next FROM call.pbx_connection_version
      WHERE connection_id = $1`,
    [connectionId],
  );
  return rows[0]?.next ?? 1;
}

/** New `pending` version (an older pending one is retired as failed); null = no events account. */
export async function addVersion(
  tx: ClientBase,
  context: { actor: Actor; kek: Kek; connection: ConnectionRow },
  input: VersionInput,
) {
  const { actor, kek, connection } = context;
  const next = await nextVersion(tx, connection.id);
  const refs = await credentialRefs(tx, { kek, connection, next }, input);
  if (!refs.events) return null;
  await tx.query(
    `UPDATE call.pbx_connection_version SET state = 'failed',
       test_result = '{"ok":false,"replaced":true}' WHERE connection_id = $1 AND state = 'pending'`,
    [connection.id],
  );
  await tx.query(
    `INSERT INTO call.pbx_connection_version (tenant_id, connection_id, version, host, port, tls,
       timezone, inbound_contexts, outbound_context, events_cred_ref, control_cred_ref, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      connection.tenant_id,
      connection.id,
      next,
      input.host,
      input.port,
      input.tls,
      input.timezone,
      input.inbound_contexts,
      input.outbound_context,
      refs.events,
      refs.control,
      actor.actorId,
    ],
  );
  await recordChange(tx, actor, { connection, version: next, change: 'version_added' });
  return next;
}

export interface NewConnection extends VersionInput {
  name: string;
  events: string;
  business_unit_id?: string | undefined;
  /** Set for a plugin driver (T-551); default AMI. */
  plugin_id?: string | undefined;
  /** An account driver (T-530); default `asterisk_ami`. */
  driver?: 'asterisk_ami' | 'grandstream_ucm' | undefined;
}

/** A disabled connection (no operational version yet) + pending version 1. */
export async function createConnection(
  tx: ClientBase,
  context: { actor: Actor; kek: Kek },
  input: NewConnection,
) {
  const { actor, kek } = context;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port, tls, timezone, inbound_contexts,
       outbound_context, status, business_unit_id, driver, plugin_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'disabled', $9, $10, $11) RETURNING id`,
    [
      actor.access.tenantId,
      input.name,
      input.host,
      input.port,
      input.tls,
      input.timezone,
      input.inbound_contexts,
      input.outbound_context,
      input.business_unit_id ?? null,
      input.plugin_id ? 'plugin' : (input.driver ?? 'asterisk_ami'),
      input.plugin_id ?? null,
    ],
  );
  const id = rows[0]?.id ?? '';
  const connection = await findConnection(tx, { access: actor.access, id });
  if (!connection) throw new Error('created PBX connection not readable');
  await addVersion(tx, { actor, kek, connection }, input);
  return id;
}
