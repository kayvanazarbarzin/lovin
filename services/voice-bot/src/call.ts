// One call (ADR-014 §2, §4, §5): the consent notice, then caller turns until the bot hands the call
// to a person (asked for, key 0, a tool, two unclear turns, the turn limit, an error) or the caller
// hangs up. PoC: the three data tools need the bot's own service principal, which is not granted
// yet, so they hand off with the tool named in the reason. Every turn reports its timings; no
// audio is kept.
import type { Socket } from 'node:net';
import { frameReader, KIND, uniqueIdOf, uuidText } from './audiosocket.ts';
import { type Action, asksForPerson, type Message, OPENING, type ReplyPart } from './brain.ts';
import { endpointer, type EndpointOptions } from './endpointing.ts';
import { player, type Player } from './player.ts';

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
  reason: Action | 'dtmf' | 'unclear' | 'turns' | 'error';
  /** Caller and bot lines, for the agent's screen pop. */
  lines: Message[];
}

/** STT, the model and TTS; `gatewaySpeech` (server.ts) wires them to the AI gateway and tts-service. */
export interface Speech {
  transcribe(pcm8k: Buffer): Promise<string>;
  reply(messages: Message[]): AsyncIterable<ReplyPart>;
  synthesize(text: string): Promise<Buffer>;
}

export interface BotOptions {
  speech: Speech;
  endpoint?: EndpointOptions;
  maxTurns?: number;
  handoff(request: HandoffRequest): Promise<void>;
  onTurn?(report: TurnReport): void;
  onError?(error: unknown): void;
}

/** Fixed sentences, synthesised once when the bot starts. */
export interface Phrases {
  notice: Buffer;
  unclear: Buffer;
  handoff: Buffer;
}

interface CallState {
  uuid: string;
  turns: number;
  unclear: number;
  busy: boolean;
  ended: boolean;
  history: Message[];
  out: Player;
}

export function handleCall(socket: Socket, options: BotOptions, phrases: Phrases) {
  const call: CallState = {
    uuid: '',
    turns: 0,
    unclear: 0,
    busy: false,
    ended: false,
    history: [...OPENING],
    out: player(socket),
  };
  const context = { call, options, phrases };
  const listen = endpointer(options.endpoint ?? {}, {
    onSpeech: () => call.out.stop(),
    onTurn: (pcm, endedAt) => {
      if (!call.busy && !call.ended) void turn(context, pcm, endedAt);
    },
  });
  socket.on('error', () => undefined);
  socket.on('data', frameReader((frame) => {
    if (frame.kind === KIND.uuid) {
      call.uuid = uuidText(frame.payload);
      call.out.play(phrases.notice);
    } else if (frame.kind === KIND.audio) listen(frame.payload, performance.now());
    else if (frame.kind === KIND.dtmf && frame.payload.toString('ascii') === '0') void handOff(context, 'dtmf');
    else if (frame.kind === KIND.hangup || frame.kind === KIND.error) socket.end();
  }));
}

type Context = { call: CallState; options: BotOptions; phrases: Phrases };

async function turn(context: Context, pcm: Buffer, endedAt: number) {
  const { call, options } = context;
  call.busy = true;
  try {
    const transcript = await options.speech.transcribe(pcm);
    const sttMs = performance.now() - endedAt;
    call.turns += 1;
    call.out.mark();
    let action: TurnReport['action'] = 'unclear';
    let llmFirstMs: number | undefined;
    if (transcript) {
      call.history.push({ role: 'user', content: transcript });
      ({ action, llmFirstMs } = asksForPerson(transcript)
        ? { action: 'handoff', llmFirstMs: performance.now() - endedAt }
        : await speakReply(context, endedAt));
    }
    await afterReply(context, action);
    const first = call.out.firstFrameAt();
    const firstAudioMs = first === undefined ? undefined : first - endedAt;
    options.onTurn?.({ call: call.uuid, turn: call.turns, transcript, action, sttMs, llmFirstMs, firstAudioMs });
  } catch (error) {
    options.onError?.(error);
    await handOff(context, 'error');
  } finally {
    call.busy = false;
  }
}

/** A tool or a person ends the bot's part; so do two unclear turns or the turn limit. */
async function afterReply(context: Context, action: TurnReport['action']) {
  const { call, options, phrases } = context;
  if (action === 'unclear') {
    call.unclear += 1;
    if (call.unclear < 2) return call.out.play(phrases.unclear);
  }
  if (action !== 'answer') return await handOff(context, action);
  if (call.turns >= (options.maxTurns ?? 6)) await handOff(context, 'turns');
}

/** Streams the model's sentences to TTS and the call; a tool or hand-off stops after the action. */
async function speakReply({ call, options }: Context, endedAt: number) {
  let action: Action = 'answer';
  let llmFirstMs: number | undefined;
  const said: string[] = [];
  for await (const part of options.speech.reply(call.history)) {
    if ('action' in part) {
      action = part.action;
      if (action === 'answer') continue;
      llmFirstMs = performance.now() - endedAt;
      break;
    }
    llmFirstMs ??= performance.now() - endedAt;
    call.out.play(await options.speech.synthesize(part.sentence));
    said.push(part.sentence);
  }
  if (said.length > 0) call.history.push({ role: 'assistant', content: said.join(' ') });
  return { action, llmFirstMs };
}

async function handOff({ call, options, phrases }: Context, reason: HandoffRequest['reason']) {
  if (call.ended) return;
  call.ended = true;
  call.out.stop();
  await call.out.idle();
  call.out.play(phrases.handoff);
  await call.out.idle();
  const lines = call.history.slice(OPENING.length);
  await options.handoff({ call: call.uuid, uniqueId: uniqueIdOf(call.uuid), reason, lines });
}
