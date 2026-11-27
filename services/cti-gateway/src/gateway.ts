// One worker per PbxConnection: AMI events → call store; every (re)connect resynchronizes with
// CoreShowChannels because AMI does not replay events missed while disconnected.
import type { Pool } from 'pg';
import { startAmi } from './ami-client.ts';
import { channelOf, toCallEvent, type ChannelSnapshot } from './calls.ts';
import { applyCallEvent, reconcile, type Connection } from './store.ts';

export interface PbxEndpoint {
  host: string;
  port: number;
  username: string;
  secret: string;
}

export function startConnection(
  pool: Pool,
  connection: Connection,
  endpoint: PbxEndpoint,
  options: { heartbeatMs?: number; onError?: (error: unknown) => void } = {},
) {
  const setStatus = (status: 'connected' | 'disconnected') =>
    pool
      .query('UPDATE call.pbx_connection SET status = $2 WHERE id = $1', [connection.id, status])
      .then(
        () => undefined,
        () => undefined,
      );
  return startAmi({
    ...endpoint,
    ...(options.heartbeatMs ? { heartbeatMs: options.heartbeatMs } : {}),
    ...(options.onError ? { onError: options.onError } : {}),
    backoff: { baseMs: 500, capMs: 30_000 },
    onEvent: async (message) => {
      const event = toCallEvent(message);
      if (event) await applyCallEvent(pool, connection, event);
    },
    onConnect: async (session) => {
      const messages = await session.request({ Action: 'CoreShowChannels' }, 10_000);
      const live = messages
        .filter((message) => message['Event'] === 'CoreShowChannel')
        .map((message) => channelOf(message))
        .filter((channel): channel is ChannelSnapshot => channel !== null);
      await reconcile(pool, connection, live);
    },
    onState: (state) => void setStatus(state),
  });
}
