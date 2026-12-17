// The voice bot's AudioSocket server (ADR-014 §1–2): Asterisk connects once per bot call. The fixed
// sentences are synthesised once at start, so the notice plays as soon as the call arrives.
import { createServer, type Server } from 'node:net';
import { reply } from './brain.ts';
import { type BotOptions, handleCall, type Phrases, type Speech } from './call.ts';
import { type GatewayOptions, synthesize, transcribe, type TtsOptions } from './speech.ts';

export const PHRASES = {
  notice:
    'سلام. پاسخ این تماس خودکار است و گفته‌های شما فقط برای پاسخ‌گویی پردازش می‌شود. ' +
    'برای صحبت با کارشناس، صفر را بزنید یا بگویید اپراتور.',
  unclear: 'متوجه نشدم؛ لطفاً دوباره بگویید.',
  handoff: 'چند لحظه صبر کنید، شما را به کارشناس وصل می‌کنم.',
};

export interface VoiceBot {
  port: number;
  close(): Promise<void>;
}

export async function startVoiceBot(options: BotOptions & { host?: string; port?: number }): Promise<VoiceBot> {
  const phrases: Phrases = {
    notice: await options.speech.synthesize(PHRASES.notice),
    unclear: await options.speech.synthesize(PHRASES.unclear),
    handoff: await options.speech.synthesize(PHRASES.handoff),
  };
  const server = createServer((socket) => handleCall(socket, options, phrases));
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, options.host ?? '0.0.0.0', resolve));
  const address = server.address();
  return {
    port: typeof address === 'object' && address ? address.port : 0,
    close: () => closeServer(server),
  };
}

/** STT and the model through the AI gateway, TTS through the tts-service job directory. */
export function gatewaySpeech(gateway: GatewayOptions, tts: TtsOptions): Speech {
  return {
    transcribe: (pcm) => transcribe(gateway, pcm),
    reply: (messages) => reply(gateway, messages),
    synthesize: (text) => synthesize(tts, text),
  };
}

function closeServer(server: Server) {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}
