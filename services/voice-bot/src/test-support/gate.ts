// A call gate that allows every call with the `cti.voice_bot` defaults, for tests of the call path
// that do not exercise the gateway's checks (voice-bot.integration.test.ts does).
import { VOICE_BOT_DEFAULT } from '@lavin/settings';
import type { CallGate } from '../index.ts';

export const DEFAULT_CONSENT = VOICE_BOT_DEFAULT.consent_text;

/** `ended` collects the ids the bot reports as ended. */
export function openGate(ended: string[] = [], maxSeconds = 600): CallGate {
  let count = 0;
  return {
    start: async () => ({
      id: `call-${(count += 1)}`,
      consent: DEFAULT_CONSENT,
      voice: { voice: VOICE_BOT_DEFAULT.voice, speaker: VOICE_BOT_DEFAULT.speaker },
      maxTurns: VOICE_BOT_DEFAULT.max_turns,
      maxSeconds,
    }),
    end: async (id) => {
      ended.push(id);
    },
  };
}
