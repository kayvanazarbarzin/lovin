// Entry point (T-558): the container `voice-bot` (compose profile `voice`), or from the repo root
// `node --env-file=.env services/voice-bot/src/main.ts`. Logs are JSON lines with the call id, the
// reason and timings only: no transcript, no caller number. A hand-off goes to the API (T-559), and
// cti-gateway redirects the call; a refused one only closes the AudioSocket, so the dialplan goes on.
import { writeFile } from 'node:fs/promises';
import { serviceToken } from '@lavin/http';
import { loadConfig } from './config.ts';
import { gatewayCalls } from './gate.ts';
import { apiHandoff } from './handoff.ts';
import { gatewaySpeech, startVoiceBot } from './server.ts';

const config = loadConfig(process.env);
const token = serviceToken(config.token);
const gateway = { baseUrl: config.gatewayUrl, token };
const handoff = apiHandoff({ baseUrl: config.apiUrl, token });
const log = (fields: object) => console.info(JSON.stringify(fields));
const calls = gatewayCalls(gateway);

const bot = await startVoiceBot({
  host: config.host,
  port: config.port,
  speech: gatewaySpeech(gateway, { jobsDir: config.ttsJobsDir }),
  calls: {
    start: async () => {
      const opening = await calls.start();
      if ('refused' in opening) log({ level: 'info', msg: 'voice-bot.refused', code: opening.refused });
      return opening;
    },
    end: (id) => calls.end(id),
  },
  handoff: async (request) => {
    log({ level: 'info', msg: 'voice-bot.handoff', call: request.call, reason: request.reason });
    return handoff(request);
  },
  onTurn: ({ call, turn, action, sttMs, llmFirstMs, firstAudioMs }) =>
    log({ level: 'info', msg: 'voice-bot.turn', call, turn, action, sttMs, llmFirstMs, firstAudioMs }),
  onError: (error) =>
    log({ level: 'error', msg: 'voice-bot.error', error: error instanceof Error ? error.message : String(error) }),
});
await writeFile(config.readyFile, new Date().toISOString());
log({ level: 'info', msg: 'voice-bot.listening', port: bot.port });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void bot.close().then(() => process.exit(0));
  });
}
