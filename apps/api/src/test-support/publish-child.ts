// AT-13 helper of the publish test (T-324): a separate process that runs the channel gateway's
// send of one publication's request and is killed by the test while the Bot API stand-in holds the
// call open. Input comes as JSON in PUBLISH_CHILD (test values only).
import { sendBot, type BotSend } from '@lavin/channel-gateway';
import { kekFromBytes } from '@lavin/settings';
import pg from 'pg';

interface ChildInput {
  database: pg.PoolConfig;
  kek: string;
  baseUrl: string;
  request: BotSend;
}

const input = JSON.parse(process.env['PUBLISH_CHILD'] ?? '{}') as ChildInput;
const pool = new pg.Pool(input.database);
const kek = kekFromBytes(Buffer.from(input.kek, 'base64'));
const result = await sendBot({ pool, kek, baseUrls: { bale: input.baseUrl } }, input.request);
console.log(result);
await pool.end();
