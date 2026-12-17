// The bot's ears and voice: STT through the AI gateway (`/v1/transcribe`, T-517) and TTS through
// the no-network tts-service's job directory (ADR-014 §3), one sentence per job.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { RATE } from './audiosocket.ts';
import { upsample, wav, wavSamples } from './audio.ts';

export interface GatewayOptions {
  baseUrl: string;
  /** A service token for the gateway (ADR-003 §7). */
  token: () => Promise<string>;
}

const transcript = z.object({ segments: z.array(z.object({ text: z.string() })) });

/** The caller's words in one turn of 8 kHz call audio. */
export async function transcribe(gateway: GatewayOptions, pcm8k: Buffer): Promise<string> {
  const response = await fetch(`${gateway.baseUrl}/v1/transcribe`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await gateway.token()}`, 'content-type': 'audio/wav' },
    body: new Uint8Array(wav(upsample(pcm8k), RATE * 2)),
  });
  if (!response.ok) throw new Error(`transcribe ${response.status}`);
  const parsed = transcript.parse(await response.json());
  return parsed.segments.map((segment) => segment.text.trim()).join(' ').trim();
}

/** A tts-service voice and one of its speakers (the tenant's `cti.voice_bot`). */
export interface Voice {
  voice: string;
  speaker?: string;
}

export interface TtsOptions extends Voice {
  jobsDir: string;
  pollMs?: number;
  waitMs?: number;
}

const ttsResult = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), voice: z.string() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);

/** One sentence as 8 kHz PCM from the TTS runner. */
export async function synthesize(tts: TtsOptions, text: string): Promise<Buffer> {
  const dir = join(tts.jobsDir, randomUUID());
  await mkdir(dir);
  try {
    const job = { text, voice: tts.voice, rate: RATE, ...(tts.speaker ? { speaker: tts.speaker } : {}) };
    // Renamed into place, so the runner never reads half a job.
    await writeFile(join(dir, 'job.json.part'), JSON.stringify(job));
    await rename(join(dir, 'job.json.part'), join(dir, 'job.json'));
    const result = await waitForResult(dir, tts);
    if (!result.ok) throw new Error(`tts ${result.error}`);
    const audio = wavSamples(await readFile(join(dir, 'audio.wav')));
    if (!audio || audio.rate !== RATE) throw new Error('tts audio');
    return audio.pcm;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function waitForResult(dir: string, tts: TtsOptions) {
  const deadline = Date.now() + (tts.waitMs ?? 10_000);
  while (Date.now() < deadline) {
    try {
      return ttsResult.parse(JSON.parse(await readFile(join(dir, 'result.json'), 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await delay(tts.pollMs ?? 10);
  }
  throw new Error('tts timeout');
}
