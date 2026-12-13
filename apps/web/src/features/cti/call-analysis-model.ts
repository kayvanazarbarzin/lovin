// Call analysis (T-523, CTI-008 / AI-009): the API's shape. The summary is read by the local model
// from the redacted transcript; a complaint only suggests a case that a person opens or dismisses.
export interface CallAnalysis {
  id: string;
  call_id: string;
  transcript_id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  error: string | null;
  transcript_version: number;
  summary: string | null;
  sentiment: 'positive' | 'neutral' | 'negative' | null;
  complaint: boolean | null;
  model_version: string | null;
  prompt_version: number | null;
  decision: 'case_opened' | 'dismissed' | null;
  case_id: string | null;
  decided_by: string | null;
  decided_at: string | null;
  version: number;
  updated_at: string;
}

export type CallAnalysisDecision = 'open_case' | 'dismiss';

/** A complaint the model found and no person has answered yet. */
export const awaitsDecision = (analysis: CallAnalysis) =>
  analysis.status === 'done' && analysis.complaint === true && analysis.decision === null;
