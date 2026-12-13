// Client of the AI gateway's `POST /v1/transcribe` (T-517/T-518): streams a 16 kHz mono PCM16 WAV
// file from disk (content) or sends one held in memory (decrypted call audio, T-522, never written
// to disk) and waits for the segments. Speech to text of an hour of audio takes many
// minutes on a CPU, so this uses node:http with one idle timeout for the whole wait (fetch would
// give up after its fixed header timeout). Refusals keep the gateway's status and code.
import { createReadStream, statSync } from 'node:fs';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { z } from 'zod';
import { GatewayError, type AiGateway } from './gateway-chat.ts';

const answer = z.object({
  segments: z.array(
    z.object({
      start: z.number(),
      end: z.number(),
      text: z.string(),
      confidence: z.number(),
    }),
  ),
  trace_id: z.string(),
  model_version: z.string(),
  audio_seconds: z.number(),
});
export type Transcription = z.infer<typeof answer>;

async function readReply(response: IncomingMessage): Promise<Transcription> {
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8') || '{}';
  let body: { code?: string };
  try {
    body = JSON.parse(text) as { code?: string };
  } catch {
    throw new GatewayError(502, 'AI_GATEWAY_FAILED'); // e.g. a proxy's HTML error page
  }
  const status = response.statusCode ?? 502;
  if (status !== 200) throw new GatewayError(status, body.code ?? 'AI_GATEWAY_FAILED');
  const parsed = answer.safeParse(body);
  if (!parsed.success) throw new GatewayError(502, 'AI_GATEWAY_FAILED');
  return parsed.data;
}

type Speech = { file: string } | { audio: Buffer };

export async function transcribeFile(
  gateway: AiGateway,
  input: Speech & { correlationId: string; timeoutMs: number },
): Promise<Transcription> {
  const url = new URL('/v1/transcribe', gateway.current ? await gateway.current() : gateway.url);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const headers = {
    authorization: `Bearer ${await gateway.token()}`,
    'content-type': 'audio/wav',
    'content-length': String('audio' in input ? input.audio.length : statSync(input.file).size),
    'x-correlation-id': input.correlationId,
  };
  return new Promise((resolve, reject) => {
    const request = send(url, { method: 'POST', headers, timeout: input.timeoutMs }, (response) => {
      readReply(response).then(resolve, reject);
    });
    request.on('timeout', () => request.destroy(new GatewayError(504, 'STT_TIMEOUT')));
    request.on('error', (error) =>
      reject(error instanceof GatewayError ? error : new GatewayError(502, 'AI_GATEWAY_FAILED')),
    );
    if ('audio' in input) request.end(input.audio);
    else
      createReadStream(input.file)
        .on('error', (error) => request.destroy(error))
        .pipe(request);
  });
}
