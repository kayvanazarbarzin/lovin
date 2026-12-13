'use server';
// BFF actions of the call transcript review page (T-522): save a person's correction (If-Match);
// answer the call analysis' complaint suggestion (T-523: open a case or dismiss, If-Match).
// The API checks cti.recording.view, the call's scope, the feature flag, the input and redacts the
// text again; this action only refuses a malformed id.
import type { Segment } from '../../../../features/content/transcript-model.ts';
import type {
  CallAnalysis,
  CallAnalysisDecision,
} from '../../../../features/cti/call-analysis-model.ts';
import type { CallTranscript } from '../../../../features/cti/call-transcript-model.ts';
import { callApi, UUID, type Outcome } from '../../../../lib/api-call.ts';

export async function saveCallTranscript(
  id: string,
  input: { version: number; segments: Segment[] },
): Promise<Outcome<CallTranscript>> {
  if (!UUID.test(id)) return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  return callApi(`/cti/transcripts/${id}/versions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'if-match': `"${Math.trunc(input.version)}"` },
    body: JSON.stringify({ segments: input.segments }),
  });
}

const DECISIONS: readonly CallAnalysisDecision[] = ['open_case', 'dismiss'];

export async function decideCallAnalysis(
  id: string,
  input: { version: number; decision: CallAnalysisDecision },
): Promise<Outcome<CallAnalysis>> {
  if (!UUID.test(id) || !DECISIONS.includes(input.decision))
    return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  return callApi(`/cti/call-analyses/${id}/decision`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'if-match': `"${Math.trunc(input.version)}"` },
    body: JSON.stringify({ decision: input.decision }),
  });
}
