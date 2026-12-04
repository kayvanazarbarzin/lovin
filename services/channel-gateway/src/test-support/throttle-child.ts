// T-212 helper: a separate worker process that sends Bale messages through the shared Valkey
// throttle, like the `channel-bale` consumer: a deferred send is tried again after its delay.
// Input comes as JSON in THROTTLE_CHILD (test values only).
import { DeferredError } from '@lavin/events';
import { kekFromBytes } from '@lavin/settings';
import { Redis } from 'ioredis';
import pg from 'pg';
import { sendBot, type BotSend } from '../bot-send.ts';
import { channelThrottle } from '../throttle.ts';

interface ChildInput {
  database: pg.PoolConfig;
  valkey: { host: string; port: number; password: string };
  kek: string;
  baseUrl: string;
  /** Epoch ms to start at, so both processes send at the same time. */
  startAt: number;
  requests: BotSend[];
}

const input = JSON.parse(process.env['THROTTLE_CHILD'] ?? '{}') as ChildInput;
const pool = new pg.Pool({ ...input.database, max: 2 });
const valkey = new Redis(input.valkey);
const deps = {
  pool,
  kek: kekFromBytes(Buffer.from(input.kek, 'base64')),
  baseUrls: { bale: input.baseUrl },
  throttle: channelThrottle({ valkey }),
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function sendUntilDone(request: BotSend) {
  for (;;) {
    try {
      return await sendBot(deps, request);
    } catch (error) {
      if (!(error instanceof DeferredError)) throw error;
      await sleep(error.delayMs);
    }
  }
}

await sleep(Math.max(0, input.startAt - Date.now()));
for (const request of input.requests) await sendUntilDone(request);
valkey.disconnect();
await pool.end();
