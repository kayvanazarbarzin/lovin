// The types of one call (call.ts) and its tool turns (call-tools.ts), apart so neither imports the
// other's code.
import type { Socket } from 'node:net';
import type { Action, Message, ReplyPart } from './brain.ts';
import type { Endpointer, EndpointOptions } from './endpointing.ts';
import type { CallGate } from './gate.ts';
import type { Player } from './player.ts';
import type { Voice } from './speech.ts';
import type { BotTools, Pending } from './tools.ts';

export interface TurnReport {
  call: string;
  turn: number;
  transcript: string;
  action: Action | 'unclear';
  /** Caller speech end → transcript; → first bot sentence from the model; → first audio out. */
  sttMs: number;
  llmFirstMs: number | undefined;
  firstAudioMs: number | undefined;
}

export interface HandoffRequest {
  call: string;
  /** Asterisk's id of the caller's channel, from the bot dialplan's UUID. */
  uniqueId: string | undefined;
  reason: Action | 'dtmf' | 'unclear' | 'turns' | 'time' | 'error' | 'refused';
  /** Caller and bot lines, for the agent's screen pop. */
  lines: Message[];
}

/** STT, the model and TTS; `gatewaySpeech` (server.ts) wires them to the AI gateway and tts-service. */
export interface Speech {
  transcribe(pcm8k: Buffer): Promise<string>;
  reply(messages: Message[]): AsyncIterable<ReplyPart>;
  synthesize(text: string, voice: Voice): Promise<Buffer>;
}

export interface BotOptions {
  speech: Speech;
  calls: CallGate;
  tools: BotTools;
  endpoint?: EndpointOptions;
  /** Neither side talking this long counts as an unclear turn (default 8 s). */
  noInputMs?: number;
  /** How long a hand-off the PBX will carry out may take before the bot lets go (default 35 s). */
  handoffWaitMs?: number;
  /** Resolves true when the PBX will take the call (redirect requested); on anything else the bot
   * closes the AudioSocket. */
  handoff(request: HandoffRequest): Promise<unknown>;
  onTurn?(report: TurnReport): void;
  onError?(error: unknown): void;
}

/** Synthesises a fixed sentence or a consent notice once per voice and keeps it. */
export type Say = (text: string, voice: Voice) => Promise<Buffer>;

export interface CallState {
  uuid: string;
  /** The gateway's answer, still on its way when the caller may already have hung up. */
  opening: Promise<void> | undefined;
  /** Set once the gateway allowed the call: its id, voice, turn limit and time limit. */
  id: string | undefined;
  voice: Voice;
  maxTurns: number;
  maxSeconds: number;
  /** The caller's speech is heard only once the consent notice is queued. */
  listening: boolean;
  /** Between the caller's first speech frames and the end of that turn. */
  speaking: boolean;
  turns: number;
  unclear: number;
  busy: boolean;
  ended: boolean;
  history: Message[];
  /** A case or a callback read back to the caller, made on «بله». */
  pending: Pending | undefined;
  out: Player;
}

export interface Context {
  call: CallState;
  options: BotOptions;
  say: Say;
  socket: Socket;
  listen: Endpointer;
  handOff(reason: HandoffRequest['reason']): Promise<void>;
}
