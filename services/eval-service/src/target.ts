// Target adapters (ADR-009 §3, PRD EVL-002, T-403): what a run asks and how. `fixture` answers from
// the run's recorded answers by case key (CI and offline installs, no model); `local_chat` and
// `channel_stub` ask the API's chat core (as the run's starter, or as the channel responder) over
// `POST /eval/internal/answer`; `call_analysis` (T-523) asks the same route for the call analysis
// prompt's labels of the case's last user turn (a call transcript). A case's earlier turns are
// history; its last user turn is answered.
// `ask` never throws: a failure is a result with a code, so one bad case never stops a run.
import { z } from 'zod';
import { askApi, type ApiClient } from './api-chat.ts';
import { source, type AskCase, type TargetResult } from './types.ts';

const fixtureAnswer = z.object({
  kind: z.enum(['answer', 'refused', 'handoff']).default('answer'),
  text: z.string(),
  sources: z.array(source).default([]),
});

export const targetSchema = z.discriminatedUnion('adapter', [
  z.object({ adapter: z.literal('fixture'), answers: z.record(z.string(), fixtureAnswer) }),
  z.object({ adapter: z.literal('local_chat'), prompt_version_id: z.uuid().optional() }),
  z.object({ adapter: z.literal('channel_stub'), prompt_version_id: z.uuid().optional() }),
  z.object({ adapter: z.literal('call_analysis'), prompt_version_id: z.uuid().optional() }),
]);
export type Target = z.output<typeof targetSchema>;

function fixture(target: Extract<Target, { adapter: 'fixture' }>, item: AskCase): TargetResult {
  const recorded = target.answers[item.key];
  if (!recorded) return { ok: false, code: 'FIXTURE_MISSING', latencyMs: 0 };
  return {
    ok: true,
    ...recorded,
    latencyMs: 0,
    traceId: null,
    modelVersion: 'fixture',
    promptVersionId: null,
    safetyFlags: [],
    tokens: 0,
  };
}

export async function ask(
  target: Target,
  item: AskCase,
  context: { runId: string; api: ApiClient | null },
): Promise<TargetResult> {
  if (item.turns.at(-1)?.role !== 'user')
    return { ok: false, code: 'LAST_TURN_NOT_USER', latencyMs: 0 };
  if (target.adapter === 'fixture') return fixture(target, item);
  if (!context.api) return { ok: false, code: 'API_NOT_CONFIGURED', latencyMs: 0 };
  return askApi(context.api, { runId: context.runId, turns: item.turns });
}
