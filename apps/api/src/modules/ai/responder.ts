// AI first responder in channel conversations (T-309, PRD AI-008): consumer of
// `inbox.conversation.updated.v1`, run by apps/worker. For an inbound message in a conversation the
// AI still handles (no assignee, never handed off), on a channel account listed in
// `ai.first_responder` (off by default), it sends one cited answer through the channel connector, or
// hands the conversation to a human: when the customer asks for one (keyword), refuses the AI
// (opt-out keyword, stored per contact in cust.consent, and every later message of that contact),
// when the model calls `handoff`, when the sources hold no answer, or when the AI is unavailable.
// Idempotent: evnt.inbox dedupes the event, and the reply's send key is derived from the inbound id.
import type { EventHandler } from '@lavin/events';
import { normalizeForCheck } from './guard/injection.ts';
import { readAiFirstResponder, type AiFirstResponder } from '@lavin/settings';
import type { ClientBase } from 'pg';
import { aiOptedOut, recordConsent } from '../consent/index.ts';
import {
  aiConversation,
  CONVERSATION_UPDATED,
  handOff,
  inboundText,
  recentTurns,
  transcript,
  writeAiReply,
  type HandoffReason,
} from '../inbox/index.ts';
import type { AssistDeps } from './assist.ts';
import { answerCustomer, summarizeForAgent } from './responder-answer.ts';

type Conversation = NonNullable<Awaited<ReturnType<typeof aiConversation>>>;
interface Turn {
  conversation: Conversation;
  inboundId: string;
  text: string;
  correlationId: string;
  teamId: string | null;
}
interface Updated {
  conversation_id?: string;
  account_id?: string;
  message_id?: string | null;
  change?: string;
  handled_by?: string;
}

const ANSWERED_CHANGES = new Set(['opened', 'reopened', 'message']);
const HISTORY_TURNS = 6;

const mentions = (text: string, phrases: string[]) => {
  const normalized = normalizeForCheck(text);
  return phrases.some((phrase) => normalized.includes(normalizeForCheck(phrase)));
};

async function optOut(tx: ClientBase, turn: Turn) {
  const { conversation } = turn;
  await recordConsent(tx, {
    tenantId: conversation.tenant_id,
    purpose: 'ai_processing',
    channel: conversation.provider,
    granted: false,
    evidence: { message_id: turn.inboundId, conversation_id: conversation.id },
    crmContactId: conversation.crm_contact_id,
    address: conversation.external_chat_id,
  });
}

/** Why the customer's own words or record send this message to a human, if they do. */
async function customerChoice(tx: ClientBase, turn: Turn, settings: AiFirstResponder) {
  const { conversation } = turn;
  const optedOut = await aiOptedOut(tx, {
    tenantId: conversation.tenant_id,
    crmContactId: conversation.crm_contact_id,
    channel: conversation.provider,
    address: conversation.external_chat_id,
  });
  if (optedOut) return 'opt_out';
  if (mentions(turn.text, settings.opt_out_keywords)) {
    await optOut(tx, turn);
    return 'opt_out';
  }
  return mentions(turn.text, settings.handoff_keywords) ? 'customer_request' : null;
}

async function handTo(deps: AssistDeps, tx: ClientBase, turn: Turn, reason: HandoffReason) {
  const { conversation, correlationId } = turn;
  const summary =
    reason === 'ai_unavailable'
      ? null
      : await summarizeForAgent(deps, {
          tenantId: conversation.tenant_id,
          transcript: await transcript(tx, conversation.id),
          correlationId,
        });
  await handOff(tx, { ...turn, reason, summary });
}

async function respond(deps: AssistDeps, tx: ClientBase, turn: Turn) {
  const { conversation } = turn;
  const history = await recentTurns(tx, {
    conversationId: conversation.id,
    beforeId: turn.inboundId,
    limit: HISTORY_TURNS,
  });
  const input = {
    ...turn,
    tenantId: conversation.tenant_id,
    conversationId: conversation.id,
    history,
    production: { channel: conversation.provider, teamId: turn.teamId ?? undefined },
  };
  const answer = await answerCustomer(deps, input).catch(() => ({
    kind: 'handoff' as const,
    reason: 'ai_unavailable' as const,
  }));
  if (answer.kind === 'handoff') return handTo(deps, tx, turn, answer.reason);
  await writeAiReply(tx, { ...turn, text: answer.text, traceId: answer.traceId });
}

async function turnOf(
  tx: ClientBase,
  tenantId: string,
  payload: Updated,
  settings: AiFirstResponder,
) {
  const account = payload.account_id ? settings.accounts[payload.account_id] : undefined;
  if (!account || !payload.conversation_id || !payload.message_id) return undefined;
  const conversation = await aiConversation(tx, { tenantId, id: payload.conversation_id });
  if (!conversation) return undefined;
  const text = await inboundText(tx, { conversationId: conversation.id, id: payload.message_id });
  if (!text?.trim()) return undefined;
  return { conversation, inboundId: payload.message_id, text, teamId: account.handoff_team_id };
}

export function firstResponder(deps: AssistDeps): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== CONVERSATION_UPDATED) return;
    const payload = event.payload as Updated;
    if (!ANSWERED_CHANGES.has(payload.change ?? '') || payload.handled_by !== 'ai') return;
    const settings = await readAiFirstResponder(tx, event.tenant_id);
    const found = await turnOf(tx, event.tenant_id, payload, settings);
    if (!found) return;
    const turn = { ...found, correlationId: event.correlation_id };
    const choice = await customerChoice(tx, turn, settings);
    if (choice) return handTo(deps, tx, turn, choice);
    await respond(deps, tx, turn);
  };
}
