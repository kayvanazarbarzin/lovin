// The worker's call analysis loop (T-523, CTI-008 / AI-009): queues an analysis for every call
// transcript waiting for or past review (again after a person's correction), then has the local
// model read one at a time through the AI gateway: summary, sentiment, complaint suggestion. On only
// with the AI gateway; whether a tenant's calls are analysed is `feature.cti.call_analysis`.
import { queueCallAnalyses, runCallAnalysis, type CallAnalysisDeps } from '@lavin/api';
import type { Running } from '@lavin/events';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const IDLE_MS = 30_000;

export function callAnalysis(deps: CallAnalysisDeps | null, health: Health): Running | null {
  if (!deps) return null;
  return startLoop({
    step: async () => {
      await queueCallAnalyses(deps.pool);
      return runCallAnalysis(deps);
    },
    idleMs: IDLE_MS,
    report: health.reporter('call-analysis'),
  });
}
