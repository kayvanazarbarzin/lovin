'use server';
// BFF actions of the transcript pages (T-518): save a version (If-Match), translate, rewrite, burn
// in, and queue speech to text. The API checks permission, unit scope, the feature flag, the review
// rule and the input; these actions only refuse a malformed id.
import type {
  Language,
  MediaJob,
  Segment,
  Transcript,
} from '../../../../features/content/transcript-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const malformed = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
const ifMatch = (version: number) => ({ 'if-match': `"${Math.trunc(version)}"` });

export async function saveTranscript(
  id: string,
  input: { version: number; segments: Segment[] },
): Promise<Outcome<Transcript>> {
  if (!UUID.test(id)) return malformed;
  return callApi(`/transcripts/${id}/versions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...ifMatch(input.version) },
    body: JSON.stringify({ segments: input.segments }),
  });
}

export async function translateTranscript(
  id: string,
  language: Language,
): Promise<Outcome<Transcript>> {
  if (!UUID.test(id)) return malformed;
  return callApi(`/transcripts/${id}/translate`, post({ language }));
}

export async function rewriteTranscript(id: string, version: number): Promise<Outcome<Transcript>> {
  if (!UUID.test(id)) return malformed;
  return callApi(`/transcripts/${id}/rewrite`, { method: 'POST', headers: ifMatch(version) });
}

export async function burnInTranscript(id: string): Promise<Outcome<MediaJob>> {
  if (!UUID.test(id)) return malformed;
  return callApi(`/transcripts/${id}/burn-in`, post());
}

export async function generateTranscript(assetId: string): Promise<Outcome<MediaJob>> {
  if (!UUID.test(assetId)) return malformed;
  return callApi(`/assets/${assetId}/transcripts/generate`, post());
}
