// Version state changes (AT-14): a passing test activates the pending version and supersedes the
// active one; a failing test marks only the pending version `failed`. Rollback re-activates a
// superseded version that once passed its test, with the capability matrix it earned then.
import type { ConnectionTestResult } from '@lavin/channel-gateway';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import type { AccountRow } from './accounts.ts';
import { recordChange, type Actor } from './changes.ts';

export interface PendingVersion {
  version: number;
  credential_name: string;
}

export async function pendingVersion(db: Queryable, accountId: string) {
  const { rows } = await db.query<PendingVersion>(
    `SELECT v.version, c.name AS credential_name FROM chnl.account_version v
       JOIN conf.secret_ref c ON c.id = v.credential_ref
      WHERE v.account_id = $1 AND v.state = 'pending' ORDER BY v.version DESC LIMIT 1`,
    [accountId],
  );
  return rows[0];
}

/** Copies a version onto the account the drivers read and makes it the only active one. */
async function activate(tx: ClientBase, account: AccountRow, version: number) {
  await tx.query(
    `UPDATE chnl.account_version SET state = 'superseded' WHERE account_id = $1 AND state = 'active'`,
    [account.id],
  );
  await tx.query(
    `UPDATE chnl.account_version SET state = 'active' WHERE account_id = $1 AND version = $2`,
    [account.id, version],
  );
  await tx.query(
    `UPDATE chnl.account a SET display_name = v.display_name, mode = v.mode,
       credential_ref = v.credential_ref, capabilities = v.capabilities,
       config_version = v.version, status = 'active'
       FROM chnl.account_version v
      WHERE a.id = $1 AND v.account_id = a.id AND v.version = $2`,
    [account.id, version],
  );
}

/** Applies a test result to a version that must still be pending; false when it no longer is.
 * A failed plugin test leaves the version pending (T-551): the plugin may just not be up yet, and
 * the admin can test again without entering both secrets once more. */
export async function applyTest(
  tx: ClientBase,
  context: { actor: Actor; account: AccountRow; version: number },
  result: ConnectionTestResult,
): Promise<boolean> {
  const { actor, account, version } = context;
  const { capabilities, ...stored } = result;
  const { rowCount } = await tx.query(
    `UPDATE chnl.account_version SET state = $3, capabilities = $4, test_result = $5,
       tested_at = now()
      WHERE account_id = $1 AND version = $2 AND state = 'pending'`,
    [
      account.id,
      version,
      result.ok || account.plugin_id ? 'pending' : 'failed',
      capabilities,
      stored,
    ],
  );
  if (rowCount !== 1) return false;
  if (result.ok) await activate(tx, account, version);
  const change = result.ok ? 'activated' : 'test_failed';
  await recordChange(tx, actor, { account, version, change, from: account.config_version });
  return true;
}

/** False when `version` is not a superseded version that passed its test. */
export async function rollback(
  tx: ClientBase,
  context: { actor: Actor; account: AccountRow },
  version: number,
): Promise<boolean> {
  const { actor, account } = context;
  const { rows } = await tx.query<{ ok: boolean }>(
    `SELECT true AS ok FROM chnl.account_version WHERE account_id = $1 AND version = $2
        AND state = 'superseded' AND (test_result ->> 'ok')::boolean`,
    [account.id, version],
  );
  if (!rows[0]) return false;
  await activate(tx, account, version);
  await recordChange(tx, actor, {
    account,
    version,
    change: 'rolled_back',
    from: account.config_version,
  });
  return true;
}
