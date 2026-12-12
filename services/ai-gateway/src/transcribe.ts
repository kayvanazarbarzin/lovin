// `POST /v1/transcribe` (T-517, ADR-010): a WAV (PCM16, mono, 16 kHz) in, Persian segments
// `{start, end, text, confidence}` out. The audio is handed to the STT runner, which has no network,
// as a directory under STT_JOBS_DIR (`audio.wav`, then `job.json`); its `result.json` is read back.
// The tenant's monthly budget in audio minutes is reserved before the job and refunded if it fails.
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { normalizePersian } from '@lavin/i18n';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { problem } from './reply.ts';
import type { ServerOptions, SttOptions } from './options.ts';
import { refund, remainingMs, reserve, settle } from './stt-budget.ts';
import { isSpeechWav, readWavHeader, SPEECH_BYTES_PER_MS } from './wav.ts';

const segment = z.strictObject({
  start: z.number().min(0),
  end: z.number().min(0),
  text: z.string().max(20_000),
  confidence: z.number().min(0).max(1),
});
// The runner's answer is checked like any input: it parses untrusted audio.
const runnerResult = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    model: z.string().min(1).max(200),
    segments: z.array(segment).max(100_000),
  }),
  z.strictObject({ ok: z.literal(false), error: z.string().max(100) }),
]);
type RunnerResult = z.infer<typeof runnerResult>;

export function registerTranscribe(app: FastifyInstance, options: ServerOptions) {
  void app.register(async (scope) => {
    // The body is streamed to the job directory, never held in memory.
    scope.addContentTypeParser('audio/wav', (_request, payload, done) => done(null, payload));
    scope.post('/v1/transcribe', (request, reply) => transcribe(options, request, reply));
  });
}

async function transcribe(options: ServerOptions, request: FastifyRequest, reply: FastifyReply) {
  const stt = options.stt;
  if (!stt) return problem(reply, 503, 'PROVIDER_NOT_CONFIGURED');
  // Other parsers (JSON) are inherited from the server; only the raw audio stream is accepted.
  if (request.headers['content-type']?.split(';')[0]?.trim() !== 'audio/wav')
    return problem(reply, 415, 'UNSUPPORTED_MEDIA_TYPE');
  if ((await remainingMs(options.pool, request.tenantId)) <= 0)
    return problem(reply, 429, 'STT_BUDGET_EXCEEDED');
  const dir = join(stt.jobsDir, randomUUID());
  await mkdir(dir);
  try {
    const audio = join(dir, 'audio.wav');
    const maxSeconds = stt.maxSeconds ?? 7_200;
    const maxBytes = maxSeconds * 1000 * SPEECH_BYTES_PER_MS + 65_536;
    const body = (request.body ?? []) as AsyncIterable<Buffer>;
    const size = await receive(body, audio, maxBytes);
    if (size > maxBytes) return problem(reply, 413, 'STT_AUDIO_TOO_LONG');
    const wav = readWavHeader(await head(audio));
    if (!wav || !isSpeechWav(wav)) return problem(reply, 415, 'STT_UNSUPPORTED_AUDIO');
    const audioMs = Math.round((size - wav.dataOffset) / SPEECH_BYTES_PER_MS);
    if (audioMs > maxSeconds * 1000) return problem(reply, 413, 'STT_AUDIO_TOO_LONG');
    const traceId = await reserve(options.pool, {
      tenantId: request.tenantId,
      correlationId: request.id,
      audioMs,
    });
    if (!traceId) return problem(reply, 429, 'STT_BUDGET_EXCEEDED');
    return await runJob({ options, stt, reply }, { dir, traceId, audioMs });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Streams the body to `path` while it fits `maxBytes` (the rest is read and dropped); its size. */
async function receive(body: AsyncIterable<Buffer>, path: string, maxBytes: number) {
  const file = await open(path, 'w');
  let size = 0;
  try {
    for await (const chunk of body) {
      size += chunk.length;
      if (size <= maxBytes) await file.write(chunk);
    }
  } finally {
    await file.close();
  }
  return size;
}

async function head(path: string) {
  const file = await open(path, 'r');
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(65_536), 0, 65_536, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

async function runJob(
  { options, stt, reply }: { options: ServerOptions; stt: SttOptions; reply: FastifyReply },
  job: { dir: string; traceId: string; audioMs: number },
) {
  const started = performance.now();
  const gone = new AbortController();
  reply.raw.on('close', () => gone.abort());
  await writeFile(join(job.dir, 'job.json'), JSON.stringify({ language: 'fa' }));
  const result = await waitForResult(job.dir, stt, gone.signal);
  if (!result?.ok) {
    await refund(options.pool, job.traceId);
    if (!result) return problem(reply, 504, 'STT_TIMEOUT');
    if (result.error === 'STT_BAD_AUDIO') return problem(reply, 415, 'STT_UNSUPPORTED_AUDIO');
    return problem(reply, 502, 'UPSTREAM_FAILED');
  }
  const durationMs = performance.now() - started;
  await settle(options.pool, { traceId: job.traceId, modelVersion: result.model, durationMs });
  return {
    segments: result.segments.map((part) => ({ ...part, text: normalizePersian(part.text) })),
    trace_id: job.traceId,
    model_version: result.model,
    audio_seconds: job.audioMs / 1000,
  };
}

/** The runner's result; undefined when the wait ran out or the caller went away. */
async function waitForResult(
  dir: string,
  stt: SttOptions,
  signal: AbortSignal,
): Promise<RunnerResult | undefined> {
  const deadline = Date.now() + (stt.waitMs ?? 3_600_000);
  while (Date.now() < deadline && !signal.aborted) {
    try {
      return runnerResult.parse(JSON.parse(await readFile(join(dir, 'result.json'), 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false, error: 'BAD' };
    }
    await delay(stt.pollMs ?? 250);
  }
  return undefined;
}
