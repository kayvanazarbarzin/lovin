// The worker's side of transcript media jobs (T-518, ADR-010 §2/§4). Burn-in: the transcript
// version the job names becomes cues (the subtitle line rules); the injected renderer (satori in
// the worker, never in the sandbox) draws each cue as a transparent PNG band, and an ffconcat list
// shows each band for its cue's time, a blank band in the gaps. The sandboxed runner scales the band
// to the video's width and lays it over the bottom. Speech to text: the runner extracts the audio
// as 16 kHz mono WAV; it goes to the AI gateway's STT (the job's lease is extended for the wait)
// and the segments become the asset's Persian transcript, origin `stt`, with model and trace.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { GatewayError, transcribeFile, type AiGateway, type Transcription } from '../ai/index.ts';
import type { MediaJobRow } from './media-jobs.ts';
import { cuesOf, isRtlLanguage, type Segment } from './subtitles.ts';
import { insertTranscript } from './transcripts.ts';

/**
 * A cue's lines as a transparent PNG band of CUE_BAND's size; no lines = a blank band. `rtl` for a
 * Persian or Arabic transcript, else each line's first strong letter decides.
 */
export type SubtitleCue = (lines: string[], direction: 'rtl' | 'auto') => Promise<Buffer>;
export const CUE_BAND = { width: 1920, height: 270 } as const;
const STT_WAIT_MS = 2 * 3600_000;

export interface TranscriptRunDeps {
  pool: Pool;
  /** The AI gateway for speech to text; transcript jobs fail without it. */
  gateway?: AiGateway | undefined;
  /** The subtitle band renderer; burn-in jobs fail without it. */
  subtitleCue?: SubtitleCue | undefined;
  /** How long speech to text may take (default two hours). */
  transcribeTimeoutMs?: number;
}

const ms = (seconds: number) => Math.round(seconds * 1000);
const duration = (millis: number) => `duration ${(millis / 1000).toFixed(3)}`;

/** Writes the cue bands, `cues.ffconcat` and the job.json of a burn-in. */
export async function burnInHandOver(deps: TranscriptRunDeps, job: MediaJobRow, dir: string) {
  if (!deps.subtitleCue) throw new Error('MEDIA_SUBTITLES_UNAVAILABLE');
  const { rows } = await deps.pool.query<{ segments: Segment[]; language: string }>(
    `SELECT v.segments, t.language FROM cntn.transcript_version v
       JOIN cntn.transcript t ON t.id = v.transcript_id
      WHERE v.transcript_id = $1 AND v.number = $2`,
    [job.params['transcript_id'], job.params['transcript_version']],
  );
  const direction = isRtlLanguage(rows[0]?.language ?? '') ? 'rtl' : 'auto';
  const list = ['ffconcat version 1.0'];
  await writeFile(join(dir, 'blank.png'), await deps.subtitleCue([], direction));
  let at = 0;
  for (const [index, cue] of cuesOf(rows[0]?.segments ?? []).entries()) {
    const [start, end] = [Math.max(ms(cue.start), at), ms(cue.end)];
    if (end <= start) continue;
    if (start > at) list.push('file blank.png', duration(start - at));
    await writeFile(
      join(dir, `cue-${index + 1}.png`),
      await deps.subtitleCue(cue.lines, direction),
    );
    list.push(`file cue-${index + 1}.png`, duration(end - start));
    at = end;
  }
  // The concat demuxer keeps a file's duration only when another file follows it.
  list.push('file blank.png');
  await writeFile(join(dir, 'cues.ffconcat'), `${list.join('\n')}\n`);
  await writeFile(
    join(dir, 'job.json'),
    JSON.stringify({ kind: 'burn_in', cues: 'cues.ffconcat' }),
  );
}

async function hear(deps: TranscriptRunDeps, job: MediaJobRow, file: string) {
  const gateway = deps.gateway as AiGateway;
  const timeoutMs = deps.transcribeTimeoutMs ?? STT_WAIT_MS;
  await deps.pool.query(
    `UPDATE cntn.media_job SET lease_until = now() + make_interval(secs => $2::double precision / 1000)
      WHERE id = $1`,
    [job.id, timeoutMs + 60_000],
  );
  try {
    return await transcribeFile(gateway, { file, correlationId: job.id, timeoutMs });
  } catch (error) {
    if (error instanceof GatewayError) return error.code;
    throw error;
  }
}

/** Speech to text of the runner's WAV into a transcript; the error code when it failed. */
export async function finishTranscript(
  deps: TranscriptRunDeps,
  job: MediaJobRow,
  input: { dir: string; result: { input: Record<string, unknown>; outputs: { file: string }[] } },
) {
  const audio = input.result.outputs[0];
  if (!deps.gateway) return 'STT_NOT_CONFIGURED';
  if (!audio) return 'MEDIA_NO_AUDIO';
  const heard: Transcription | string = await hear(deps, job, join(input.dir, audio.file));
  if (typeof heard === 'string') return heard;
  const { asset_id: assetId, business_unit_id, tenant_id } = job;
  await transaction(deps.pool, async (tx) => {
    const transcriptId = await insertTranscript(tx, {
      asset: { id: String(assetId), business_unit_id, tenant_id },
      language: 'fa',
      mediaJobId: job.id,
      first: {
        segments: heard.segments,
        origin: 'stt',
        ai: { model_version: heard.model_version, trace_id: heard.trace_id },
        createdBy: job.created_by,
      },
    });
    const result = {
      input: input.result.input,
      transcript_id: transcriptId,
      segments: heard.segments.length,
      audio_seconds: heard.audio_seconds,
      model_version: heard.model_version,
    };
    await tx.query(
      `UPDATE cntn.media_job SET status = 'done', result = $2, lease_until = NULL, updated_at = now()
        WHERE id = $1`,
      [job.id, JSON.stringify(result)],
    );
  });
  return null;
}
