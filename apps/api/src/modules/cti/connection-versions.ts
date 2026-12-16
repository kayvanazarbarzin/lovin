// Version state changes of a PBX connection (AT-14): a passing test activates the pending version
// (copied onto the operational row the gateway reads) and supersedes the active one; a failing test
// marks only the pending version `failed`, so the gateway keeps running the previous configuration.
import type { ConnectionTestResult } from '@lavin/cti-gateway';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { recordChange, type Actor } from './connection-changes.ts';
import type { ConnectionRow } from './connections.ts';

/** A stored test result: the gateway's AMI logins, or a plugin's checks with what it verified. */
export interface TestResult extends Omit<ConnectionTestResult, 'checks'> {
  checks: { name: string; ok: boolean; detail?: string }[];
  capabilities?: string[];
}

export interface PendingVersion {
  version: number;
  tenant_id: string;
  host: string;
  port: number;
  tls: boolean;
  /** The connection's driver, so a test speaks its protocol (T-530). */
  driver: string;
  events_secret: string;
  control_secret: string | null;
  test_result: TestResult | null;
}

export async function pendingVersion(db: Queryable, connectionId: string) {
  const { rows } = await db.query<PendingVersion>(
    `SELECT v.version, v.tenant_id, v.host, v.port, v.tls, v.test_result, c.driver,
            e.name AS events_secret, k.name AS control_secret
       FROM call.pbx_connection_version v
       JOIN call.pbx_connection c ON c.id = v.connection_id
       JOIN conf.secret_ref e ON e.id = v.events_cred_ref
       LEFT JOIN conf.secret_ref k ON k.id = v.control_cred_ref
      WHERE v.connection_id = $1 AND v.state = 'pending' ORDER BY v.version DESC LIMIT 1`,
    [connectionId],
  );
  return rows[0];
}

/** Queues a gateway test of the pending version; any earlier request or result is dropped. */
export async function requestTest(db: Queryable, connectionId: string, version: number) {
  await db.query(
    `UPDATE call.pbx_connection_version
        SET test_requested_at = now(), test_claimed_at = NULL, test_result = NULL, tested_at = NULL
      WHERE connection_id = $1 AND version = $2 AND state = 'pending'`,
    [connectionId, version],
  );
}

async function activate(tx: ClientBase, connection: ConnectionRow, version: number) {
  await tx.query(
    `UPDATE call.pbx_connection_version SET state = 'superseded'
      WHERE connection_id = $1 AND state = 'active'`,
    [connection.id],
  );
  await tx.query(
    `UPDATE call.pbx_connection_version SET state = 'active'
      WHERE connection_id = $1 AND version = $2`,
    [connection.id, version],
  );
  await tx.query(
    `UPDATE call.pbx_connection c SET host = v.host, port = v.port, tls = v.tls,
       timezone = v.timezone, inbound_contexts = v.inbound_contexts,
       outbound_context = v.outbound_context, events_cred_ref = v.events_cred_ref,
       control_cred_ref = v.control_cred_ref, config_version = v.version
       FROM call.pbx_connection_version v
      WHERE c.id = $1 AND v.connection_id = c.id AND v.version = $2`,
    [connection.id, version],
  );
}

/** Applies a test result to a version that must still be pending; false when it no longer is.
 * A failed plugin test leaves the version pending (T-551), so it can be tested again. */
export async function applyTest(
  tx: ClientBase,
  context: { actor: Actor; connection: ConnectionRow; version: number },
  result: TestResult,
): Promise<boolean> {
  const { actor, connection, version } = context;
  const { rowCount } = await tx.query(
    `UPDATE call.pbx_connection_version SET state = $3, test_result = $4,
       tested_at = CASE WHEN $5 THEN now() ELSE coalesce(tested_at, now()) END
      WHERE connection_id = $1 AND version = $2 AND state = 'pending'`,
    [
      connection.id,
      version,
      result.ok || connection.plugin_id ? 'pending' : 'failed',
      result,
      // A plugin version may be tested again after a failure; keep the latest attempt's time.
      connection.plugin_id !== null,
    ],
  );
  if (rowCount !== 1) return false;
  if (result.ok) await activate(tx, connection, version);
  const change = result.ok ? 'activated' : 'test_failed';
  await recordChange(tx, actor, { connection, version, change, from: connection.config_version });
  return true;
}
