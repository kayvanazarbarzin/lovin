// KPI-09 chaos run (T-418): the Bale Bot API stand-in of the `lavin-chaos` project, service `bot-api`
// (a container of the API image, test only). Any bot token is accepted. Every accepted send is
// appended to a file in the container, so the record survives `docker compose stop`/`start` (the
// outage) and the run can count each text it requested: exactly once means no duplicate sends.
import { appendFile, readFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';

const PORT = 8081;
const RECORD = '/tmp/bot-api-sent.jsonl';
const MAX_BODY_BYTES = 64 * 1024;

interface Sent {
  at: string;
  chat_id: string;
  text: string;
  message_id: number;
}

async function sent(): Promise<Sent[]> {
  const text = await readFile(RECORD, 'utf8').catch(() => '');
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Sent);
}

// Message ids go on from the record, so they stay unique across a restart.
let next = (await sent()).length + 1;

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

async function sendMessage(body: string, response: ServerResponse) {
  const params = JSON.parse(body || '{}') as { chat_id?: unknown; text?: unknown };
  const message_id = next++;
  const record: Sent = {
    at: new Date().toISOString(),
    chat_id: String(params.chat_id),
    text: String(params.text),
    message_id,
  };
  await appendFile(RECORD, `${JSON.stringify(record)}\n`);
  json(response, 200, { ok: true, result: { message_id, date: Math.floor(Date.now() / 1000) } });
}

const server = createServer((request, response) => {
  let body = '';
  request.on('data', (chunk: Buffer) => {
    body += chunk.toString('utf8');
    if (body.length > MAX_BODY_BYTES) request.destroy();
  });
  request.on('end', () => {
    const path = request.url ?? '';
    const answer = async () => {
      if (path === '/health') return json(response, 200, { ok: true });
      if (path === '/sent') return json(response, 200, await sent());
      if (/^\/bot[^/]+\/getMe$/.test(path))
        return json(response, 200, { ok: true, result: { id: 1 } });
      if (/^\/bot[^/]+\/sendMessage$/.test(path)) return sendMessage(body, response);
      json(response, 404, { ok: false, error_code: 404, description: 'Not Found' });
    };
    answer().catch(() => json(response, 500, { ok: false, error_code: 500 }));
  });
});
server.listen(PORT, '0.0.0.0', () => console.log(`bot-api stand-in on :${PORT}`));
// The outage is a stop: exit at once instead of waiting for the worker's keep-alive connections.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => process.exit(0));
