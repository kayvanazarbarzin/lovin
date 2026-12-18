// The voice bot's AudioSocket server (ADR-014 §1–2): Asterisk connects once per bot call. The fixed
// sentences are synthesised in the default voice at start (a failing tts-service stops the start);
// they and each tenant's consent notice are kept per voice, so a call's first audio needs no new
// synthesis once the notice has been said.
import { createServer, type Server } from 'node:net';
import { reply } from './brain.ts';
import { DEFAULT_VOICE, handleCall, PHRASES } from './call.ts';
import type { BotOptions, Say, Speech } from './call-types.ts';
import { type GatewayOptions, synthesize, transcribe, type TtsOptions } from './speech.ts';

export interface VoiceBot {
  port: number;
  close(): Promise<void>;
}

export async function startVoiceBot(options: BotOptions & { host?: string; port?: number }): Promise<VoiceBot> {
  const say = keptSpeech(options.speech);
  for (const text of Object.values(PHRASES)) await say(text, DEFAULT_VOICE);
  const server = createServer((socket) => handleCall(socket, options, say));
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, options.host ?? '0.0.0.0', resolve));
  const address = server.address();
  return {
    port: typeof address === 'object' && address ? address.port : 0,
    close: () => closeServer(server),
  };
}

/** A few sentences per voice; a failed synthesis is not kept. */
function keptSpeech(speech: Speech): Say {
  const kept = new Map<string, Promise<Buffer>>();
  return (text, voice) => {
    const key = JSON.stringify([voice.voice, voice.speaker ?? '', text]);
    const known = kept.get(key);
    if (known) return known;
    const audio = speech.synthesize(text, voice);
    kept.set(key, audio);
    audio.catch(() => kept.delete(key));
    return audio;
  };
}

/** STT and the model through the AI gateway, TTS through the tts-service job directory. */
export function gatewaySpeech(gateway: GatewayOptions, tts: Omit<TtsOptions, 'voice' | 'speaker'>): Speech {
  return {
    transcribe: (pcm) => transcribe(gateway, pcm),
    reply: (messages) => reply(gateway, messages),
    synthesize: (text, voice) => synthesize({ ...tts, ...voice }, text),
  };
}

function closeServer(server: Server) {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}
