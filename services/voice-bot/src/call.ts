// One call (ADR-014 §2, §4, §5). The AI gateway first says whether the bot may answer (T-558: the
// flag, bot and STT minutes) and with which consent notice, voice, turn and time limit; a refusal
// hands the caller to a person at once, without a word and without listening. Then the notice, then
// caller turns until the bot hands the call to a person (asked for, key 0, a tool, two unclear
// turns (silence counts as one), the turn or time limit, an error) or the caller hangs up; the
// gateway is told when the call ends.
// A hand-off the API accepted (T-559) is cti-gateway's redirect of the channel: the bot keeps the
// AudioSocket open until the PBX takes the call (at most `handoffWaitMs`); after any other hand-off
// it closes the AudioSocket at once, so the dialplan goes on (to a queue). PoC: the three data tools need the bot's own service
// principal, which is not granted yet, so they hand off with the tool named in the reason. Every
// turn reports its timings; no audio is kept.
import type { Socket } from 'node:net';
import { frameReader, keepAlive, KIND, uniqueIdOf, uuidText } from './audiosocket.ts';
import { type Action, asksForPerson, type Message, OPENING, type ReplyPart } from './brain.ts';
import { type Endpointer, endpointer, type EndpointOptions } from './endpointing.ts';
import type { CallGate } from './gate.ts';
import { player, type Player } from './player.ts';
import type { Voice } from './speech.ts';

/** The owner's choice (T-558) and the `cti.voice_bot` default, until the gateway names the tenant's. */
export const DEFAULT_VOICE: Voice = { voice: 'alifthi', speaker: 'fleurs' };

/** The bot's fixed sentences; the consent notice is the tenant's (`cti.voice_bot`). */
export const PHRASES = {
  unclear: 'متوجه نشدم؛ لطفاً دوباره بگویید.',
  handoff: 'چند لحظه صبر کنید، شما را به کارشناس وصل می‌کنم.',
};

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

interface CallState {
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
  out: Player;
}

type Context = { call: CallState; options: BotOptions; say: Say; socket: Socket; listen: Endpointer };

export function handleCall(socket: Socket, options: BotOptions, say: Say) {
  const call: CallState = {
    uuid: '',
    opening: undefined,
    id: undefined,
    voice: DEFAULT_VOICE,
    maxTurns: 6,
    maxSeconds: 600,
    listening: false,
    speaking: false,
    turns: 0,
    unclear: 0,
    busy: false,
    ended: false,
    history: [...OPENING],
    out: player(socket),
  };
  const listen = endpointer(options.endpoint ?? {}, {
    onSpeech: () => {
      call.speaking = true;
      call.out.stop();
    },
    onTurn: (pcm, endedAt) => {
      call.speaking = false;
      if (!call.busy && !call.ended) void turn(context, pcm, endedAt);
    },
  });
  const context: Context = { call, options, say, socket, listen };
  socket.on('error', () => undefined);
  socket.on('close', () => void close(context));
  keepAlive(socket, () => call.out.playing());
  socket.on('data', frameReader((frame) => {
    if (frame.kind === KIND.uuid) call.opening = open(context, uuidText(frame.payload));
    else if (frame.kind === KIND.audio && call.listening && !call.ended) listen.push(frame.payload, performance.now());
    else if (frame.kind === KIND.dtmf && frame.payload.toString('ascii') === '0') void handOff(context, 'dtmf');
    else if (frame.kind === KIND.hangup || frame.kind === KIND.error) socket.end();
  }));
}

/** Asks the gateway; nothing is heard or said before it allows the call. */
async function open(context: Context, uuid: string) {
  const { call, options, say } = context;
  call.uuid = uuid;
  try {
    const opening = await options.calls.start();
    if ('refused' in opening) return await handOff(context, 'refused');
    const { id, voice, maxTurns, maxSeconds } = opening;
    Object.assign(call, { id, voice, maxTurns, maxSeconds });
    const notice = await say(opening.consent, voice);
    if (call.ended) return;
    call.out.play(notice);
    call.listening = true;
    watch(context);
  } catch (error) {
    options.onError?.(error);
    await handOff(context, 'error');
  }
}

const TICK_MS = 1_000;

/** Once a second: a call past its time limit (the bot minutes left, at most 10 min) hands off, and
 * `noInputMs` with neither side talking counts as an unclear turn, so a silent line reaches a person. */
function watch(context: Context) {
  const { call, options } = context;
  const started = performance.now();
  const noInputMs = options.noInputMs ?? 8_000;
  let quietMs = 0;
  const timer = setInterval(() => {
    if (call.ended) return clearInterval(timer);
    if (performance.now() - started >= call.maxSeconds * 1000) return void handOff(context, 'time');
    quietMs = call.busy || call.speaking || call.out.playing() ? 0 : quietMs + TICK_MS;
    if (quietMs < noInputMs) return;
    quietMs = 0;
    afterReply(context, 'unclear').catch((error: unknown) => options.onError?.(error));
  }, TICK_MS);
}

async function close({ call, options, listen }: Context) {
  call.ended = true;
  listen.stop();
  call.out.stop();
  await call.opening;
  if (call.id) await options.calls.end(call.id).catch((error: unknown) => options.onError?.(error));
}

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
  const { call, say } = context;
  if (action === 'unclear') {
    call.unclear += 1;
    if (call.unclear < 2) return call.out.play(await say(PHRASES.unclear, call.voice));
  }
  if (action !== 'answer') return await handOff(context, action);
  if (call.turns >= call.maxTurns) await handOff(context, 'turns');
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
    call.out.play(await options.speech.synthesize(part.sentence, call.voice));
    said.push(part.sentence);
  }
  if (said.length > 0) call.history.push({ role: 'assistant', content: said.join(' ') });
  return { action, llmFirstMs };
}

async function handOff(context: Context, reason: HandoffRequest['reason']) {
  const { call, options, socket, listen } = context;
  if (call.ended) return;
  call.ended = true;
  listen.stop();
  call.out.stop();
  await lastWord(context);
  const lines = call.history.slice(OPENING.length);
  const request = { call: call.uuid, uniqueId: uniqueIdOf(call.uuid), reason, lines };
  const taken = await options.handoff(request).catch((error: unknown) => options.onError?.(error));
  if (taken === true) await released(socket, options.handoffWaitMs ?? 35_000);
  socket.end();
}

/** Resolves when the PBX closes the AudioSocket (the redirect took the channel) or after `ms`. */
const released = (socket: Socket, ms: number) =>
  new Promise<void>((resolve) => {
    if (socket.closed) return resolve();
    const timer = setTimeout(resolve, ms);
    socket.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });

/** The bot says it is passing the call on, only on a call it was allowed to answer; a failure here
 * never stops the hand-off. */
async function lastWord({ call, options, say }: Context) {
  if (!call.id) return;
  try {
    call.out.play(await say(PHRASES.handoff, call.voice));
    await call.out.idle();
  } catch (error) {
    options.onError?.(error);
  }
}
