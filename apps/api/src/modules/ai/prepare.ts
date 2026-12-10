// Guardrails around the chat core (T-307, ADR-004 §5, AI-006). Input: the tenant's policy refusal
// list and the injection rules check every turn the client sent; retrieved chunks that carry an
// injection are dropped; the model classifier checks the question before the main model runs
// (a failed classifier is flagged, not fatal: the data rule and output check still apply). Output:
// a sentence filter (see guard/output.ts). Every refusal is traced with its flags. While an AI
// change release is staged (T-407), the answer uses the candidate prompt version for the release's
// share of routing keys (a user, or a channel conversation) or its pilot team.
import type { Access } from '@lavin/authz';
import { t } from '@lavin/i18n';
import { readAiRefusalTopics, type PiiKind } from '@lavin/settings';
import {
  citationsOf,
  ground,
  notInSources,
  PROMPTS,
  recordRequest,
  replyRequest,
  traceRefusal,
  type AssistDeps,
  type SourceCitation,
  type Turn,
} from './assist.ts';
import type { ChatRequest } from './gateway-chat.ts';
import { classifyInjection, injectionRuleHit, normalizeForCheck } from './guard/injection.ts';
import { createOutputFilter } from './guard/output.ts';
import { stagedVersion } from './release-routing.ts';

export type OutputFilter = ReturnType<typeof createOutputFilter>;
export type Prepared =
  | { kind: 'answered'; answer: string; traceId: string }
  | { kind: 'model'; request: ChatRequest; filter: OutputFilter; citations: SourceCitation[] };

/** PII kinds `access` may not read: those with a field policy on `crm.contact`; cards always. */
export function maskedPiiFor(access: Access): PiiKind[] {
  const rules = access.redactions['crm.contact'] ?? {};
  const kinds = (['phone', 'email', 'national_id'] as const).filter((kind) =>
    Object.hasOwn(rules, kind),
  );
  return ['card', ...kinds];
}

function screen(texts: string[], refused: string[]) {
  const normalized = texts.map(normalizeForCheck);
  const phrases = refused.map(normalizeForCheck);
  if (normalized.some((text) => phrases.some((phrase) => text.includes(phrase))))
    return 'policy_refusal';
  if (texts.some(injectionRuleHit)) return 'prompt_injection';
  return null;
}

/** Policy refusal list and injection rules over client text; the flag of the first hit, or null. */
export async function screenTurns(
  deps: Pick<AssistDeps, 'pool'>,
  tenantId: string,
  texts: string[],
) {
  return screen(texts, await readAiRefusalTopics(deps.pool, tenantId));
}

type Context = { deps: AssistDeps; access: Access; correlationId: string };

async function refuse(context: Context, input: { flags: string[]; retrievalIds?: string[] }) {
  const traceId = await traceRefusal(context.deps.pool, {
    tenantId: context.access.tenantId,
    correlationId: context.correlationId,
    retrievalIds: input.retrievalIds ?? [],
    flags: input.flags,
  });
  const answer = input.flags.includes('not_in_sources') ? notInSources() : t('ai.refused');
  return { kind: 'answered' as const, answer, traceId };
}

type ReplyInput = {
  question: string;
  history: Turn[];
  /** EVAL runs: the version under test; otherwise a staged release may pick it. */
  promptVersionId?: string | undefined;
  /** Who keeps the same version across turns (default: the user, else the request). */
  routingKey?: string | undefined;
  /** The knowledge gate's EVAL run: also retrieve the versions waiting for it (T-421). */
  knowledgeCandidates?: boolean | undefined;
};

async function versionFor(context: Context, input: ReplyInput) {
  if (input.promptVersionId) return input.promptVersionId;
  const { access } = context;
  return stagedVersion(context.deps.pool, {
    tenantId: access.tenantId,
    key: PROMPTS.reply,
    routingKey: input.routingKey ?? access.userId ?? context.correlationId,
    teamIds: access.teamIds,
  });
}

export async function prepareReply(context: Context, input: ReplyInput): Promise<Prepared> {
  const { deps, access, correlationId } = context;
  const refused = await readAiRefusalTopics(deps.pool, access.tenantId);
  const texts = [input.question, ...input.history.map((turn) => turn.content)];
  const hit = screen(texts, refused);
  if (hit) return refuse(context, { flags: [hit] });
  const found = await ground(deps, access, input.question, input.knowledgeCandidates);
  const sources = found.sources.filter((source) => !injectionRuleHit(source.content));
  const flags = sources.length < found.sources.length ? ['source_injection_dropped'] : [];
  const retrievalIds = found.retrievalIds;
  if (sources.length === 0)
    return refuse(context, { flags: ['not_in_sources', ...flags], retrievalIds });
  const verdict = await classifyInjection(deps.gateway, { text: input.question, correlationId });
  if (verdict === 'attack')
    return refuse(context, { flags: [...flags, 'prompt_injection_model'], retrievalIds });
  if (verdict === 'unavailable') flags.push('injection_check_unavailable');
  const grounding = { sources, retrievalIds };
  const promptVersionId = await versionFor(context, input);
  return {
    kind: 'model',
    request: replyRequest(grounding, { ...input, promptVersionId, correlationId, flags }),
    citations: citationsOf(sources),
    filter: createOutputFilter({
      mode: 'cited',
      sources: sources.map((source) => source.content),
      refusedPhrases: refused,
      maskedPii: maskedPiiFor(access),
    }),
  };
}

/** Summary or next action of a record: its text is data; injections in it are flagged only. */
export async function prepareRecord(
  context: Context,
  input: { promptKey: string; subjectType: string; digest: string },
) {
  const { deps, access, correlationId } = context;
  const refused = await readAiRefusalTopics(deps.pool, access.tenantId);
  const flags = injectionRuleHit(input.digest) ? ['record_injection'] : [];
  const request = recordRequest(input.promptKey, { ...input, correlationId, flags });
  const filter = createOutputFilter({
    // A summary restates the record, so its numbers must be in it; a next action is a suggestion.
    mode: input.promptKey === PROMPTS.summarize ? 'data' : 'free',
    sources: [input.digest],
    refusedPhrases: refused,
    maskedPii: maskedPiiFor(access),
  });
  return { request, filter };
}
