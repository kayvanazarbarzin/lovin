// One worker per PbxConnection: driver events → call store; every (re)connect resynchronizes the
// open calls with the PBX's live channels because missed events are never replayed.
import type { Pool } from 'pg';
import type { PbxDriver } from './driver.ts';
import { applyCallEvent, reconcile, type Connection } from './store.ts';

export function startConnection(pool: Pool, connection: Connection, driver: PbxDriver) {
  // An admin's `disabled` wins over a late status write from a worker being stopped.
  const setStatus = (status: 'connected' | 'disconnected') =>
    pool
      .query("UPDATE call.pbx_connection SET status = $2 WHERE id = $1 AND status <> 'disabled'", [
        connection.id,
        status,
      ])
      .then(
        () => undefined,
        () => undefined,
      );
  driver.subscribeEvents({
    onEvent: (event) => applyCallEvent(pool, connection, event),
    onResync: (live) => reconcile(pool, connection, live),
    onState: (state) => void setStatus(state),
  });
  return driver;
}
