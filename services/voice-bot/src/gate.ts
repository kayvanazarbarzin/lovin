// Whether the bot may take a call, and how (T-558, ADR-014 §5): the bot has no database access, so
// the AI gateway answers from the tenant's flag, budgets and `cti.voice_bot` setting
// (`POST /v1/voice/calls`) and is told when the call ends (`POST /v1/voice/calls/{id}/end`), which
// counts its length against the bot minutes.
import { z } from 'zod';
import type { GatewayOptions, Voice } from './speech.ts';

export interface CallStart {
  id: string;
  /** The tenant's notice, played before the bot listens. */
  consent: string;
  voice: Voice;
  maxTurns: number;
  /** The bot minutes left this month, at most the gateway's call limit. */
  maxSeconds: number;
}

/** A refusal names the gateway's code: flag off, no bot minutes or no STT minutes left. */
export type CallOpening = CallStart | { refused: string };

export interface CallGate {
  start(): Promise<CallOpening>;
  end(id: string): Promise<void>;
}

const started = z.object({
  call_id: z.uuid(),
  consent_text: z.string().min(1),
  voice: z.string().min(1),
  speaker: z.string().min(1),
  max_turns: z.int().min(1),
  max_seconds: z.int().min(1),
});
const refusal = z.object({ code: z.string() });
const REFUSALS = new Set([404, 429]);

export function gatewayCalls(gateway: GatewayOptions): CallGate {
  const post = async (path: string) =>
    fetch(`${gateway.baseUrl}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await gateway.token()}` },
      signal: AbortSignal.timeout(5_000),
    });
  return {
    async start() {
      const response = await post('/v1/voice/calls');
      if (REFUSALS.has(response.status)) return { refused: refusal.parse(await response.json()).code };
      if (response.status !== 201) throw new Error(`voice call ${response.status}`);
      const body = started.parse(await response.json());
      return {
        id: body.call_id,
        consent: body.consent_text,
        voice: { voice: body.voice, speaker: body.speaker },
        maxTurns: body.max_turns,
        maxSeconds: body.max_seconds,
      };
    },
    async end(id) {
      const response = await post(`/v1/voice/calls/${encodeURIComponent(id)}/end`);
      if (!response.ok) throw new Error(`voice call end ${response.status}`);
    },
  };
}
