// Connection tests requested by the API (T-219): a gateway claims one requested pending version at
// a time (`FOR UPDATE SKIP LOCKED`, so two gateways never test one request), runs the AMI test and
// stores the raw result. The API applies it (state, activation, audit) under its own lock. A request
// older than TEST_TTL_SECONDS is left alone: the API has stopped waiting for it.
import type { Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { testConnectionVersion, type AmiTarget } from './connection-test.ts';

export const TEST_TTL_SECONDS = 60;

interface ClaimedVersion extends AmiTarget {
  connection_id: string;
  version: number;
  events_secret: string;
  control_secret: string | null;
}

const CLAIM = `
  UPDATE call.pbx_connection_version v SET test_claimed_at = now()
   WHERE (v.connection_id, v.version) = (
           SELECT connection_id, version FROM call.pbx_connection_version
            WHERE state = 'pending' AND test_requested_at IS NOT NULL AND test_claimed_at IS NULL
              AND test_requested_at > now() - make_interval(secs => $1)
            ORDER BY test_requested_at LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING v.connection_id, v.version, v.tenant_id, v.host, v.port, v.tls,
            (SELECT driver FROM call.pbx_connection WHERE id = v.connection_id) AS driver,
            (SELECT name FROM conf.secret_ref WHERE id = v.events_cred_ref) AS events_secret,
            (SELECT name FROM conf.secret_ref WHERE id = v.control_cred_ref) AS control_secret`;

/** Tests every requested version; returns how many were tested. */
export async function testRequestedVersions(store: { pool: Pool; kek: Kek }) {
  let tested = 0;
  for (;;) {
    const { rows } = await store.pool.query<ClaimedVersion>(CLAIM, [TEST_TTL_SECONDS]);
    const row = rows[0];
    if (!row) return tested;
    const result = await testConnectionVersion(store, row);
    await store.pool.query(
      `UPDATE call.pbx_connection_version SET test_result = $3, tested_at = now()
        WHERE connection_id = $1 AND version = $2 AND state = 'pending'`,
      [row.connection_id, row.version, result],
    );
    tested += 1;
  }
}
