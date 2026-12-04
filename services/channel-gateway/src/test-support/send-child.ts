// AT-13 helper: a separate process that runs one Bot API send and is killed by the test while the
// provider stand-in holds the request open. Input comes as JSON in SEND_CHILD (test values only).
import { kekFromBytes } from '@lavin/settings';
import pg from 'pg';
import { sendBot, type BotSend } from '../bot-send.ts';

interface ChildInput {
  database: pg.PoolConfig;
  kek: string;
  baseUrl: string;
  request: BotSend;
}

const input = JSON.parse(process.env['SEND_CHILD'] ?? '{}') as ChildInput;
const pool = new pg.Pool(input.database);
const kek = kekFromBytes(Buffer.from(input.kek, 'base64'));
console.log('sending');
const result = await sendBot({ pool, kek, baseUrls: { bale: input.baseUrl } }, input.request);
console.log(result);
await pool.end();
