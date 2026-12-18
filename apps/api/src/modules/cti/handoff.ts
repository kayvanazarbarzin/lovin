// Voice bot hand-off (T-559, ADR-014 §4): the bot, as its own service principal holding
// `cti.call.transfer`, asks to pass a live call to a person. The call is the one whose linkedid is
// the Asterisk id of the channel the bot talks to (the caller's own channel runs AudioSocket), in
// the principal's scope and not yet with an agent; one request per call. The target is the
// tenant's `cti.voice_bot.handoff_extension`, never the bot's choice. Turn texts are masked as
// transcripts are (T-522) before they are stored, and kept as long as recordings
// (`cti.recording_retention_days`, owner 2026-12-18); the event carries no text. cti-gateway does
// the redirect.
import type { Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import { readRecordingRetention, readVoiceBot } from '@lavin/settings';
import type { ClientBase, Pool } from 'pg';
import { writeAudit } from '../audit/index.ts';
import { CALL_AGENT_JOINS, callScope } from './call-scope.ts';
import { redactSegments } from './redact.ts';

export const TRANSFER = 'cti.call.transfer';
/** The only client that may hand a call off: the voice bot. */
export const VOICE_BOT_CLIENT = 'lavin-voice-bot';
export const HANDOFF_REASONS = [
  'answer',
  'case_status',
  'create_case',
  'callback',
  'handoff',
  'dtmf',
  'unclear',
  'turns',
  'time',
  'error',
  'refused',
] as const;
export type HandoffReason = (typeof HANDOFF_REASONS)[number];

export interface HandoffTurn {
  role: 'caller' | 'bot';
  text: string;
}

export interface HandoffActor {
  access: Access;
  type: 'user' | 'service';
  id: string;
  correlationId: string;
}

export interface HandoffInput {
  channelId: string;
  reason: HandoffReason;
  turns: HandoffTurn[];
}

type Outcome =
  | { kind: 'missing' | 'no_target' | 'exists' }
  | { kind: 'requested'; id: string; callId: string };

async function liveCall(tx: ClientBase, access: Access, channelId: string) {
  const scope = callScope(access, TRANSFER, 2);
  const { rows } = await tx.query<{ id: string; connection_id: string }>(
    `SELECT DISTINCT c.id, c.connection_id FROM call.call c ${CALL_AGENT_JOINS}
      WHERE c.linkedid = $1 AND c.ended_at IS NULL AND c.agent_user_id IS NULL AND ${scope.text}`,
    [channelId, ...scope.values],
  );
  // Two live calls with one linkedid (two PBXs of a tenant) cannot be told apart: refuse.
  return rows.length === 1 ? rows[0] : undefined;
}

/** Records the hand-off of a live call in scope; refusals say why. */
export async function requestHandoff(
  tx: ClientBase,
  actor: HandoffActor,
  input: HandoffInput,
): Promise<Outcome> {
  const call = await liveCall(tx, actor.access, input.channelId);
  if (!call) return { kind: 'missing' };
  const tenantId = actor.access.tenantId;
  const extension = (await readVoiceBot(tx, tenantId)).handoff_extension;
  if (!extension) return { kind: 'no_target' };
  const turns = redactSegments(input.turns).segments;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO call.handoff_request (tenant_id, call_id, connection_id, channel, extension,
       reason, turns, retain_until)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(days => $8))
     ON CONFLICT (call_id) DO NOTHING RETURNING id`,
    [
      tenantId,
      call.id,
      call.connection_id,
      input.channelId,
      extension,
      input.reason,
      JSON.stringify(turns),
      await readRecordingRetention(tx, tenantId),
    ],
  );
  const id = rows[0]?.id;
  if (!id) return { kind: 'exists' };
  await record(tx, actor, { id, callId: call.id, reason: input.reason });
  return { kind: 'requested', id, callId: call.id };
}

async function record(
  tx: ClientBase,
  actor: HandoffActor,
  input: { id: string; callId: string; reason: HandoffReason },
) {
  const tenantId = actor.access.tenantId;
  await writeAudit(tx, {
    tenant_id: tenantId,
    actor_type: actor.type,
    actor_id: actor.id,
    action: TRANSFER,
    entity_type: 'cti.call',
    entity_id: input.callId,
    changes: { reason: input.reason, request_id: input.id },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: tenantId,
      event_type: 'call.handoff.requested.v1',
      schema_version: 1,
      aggregate_type: 'call_handoff',
      aggregate_id: input.id,
      aggregate_version: 1,
      correlation_id: actor.correlationId,
      actor: { type: actor.type, id: actor.id },
      payload: { call_id: input.callId, request_id: input.id, reason: input.reason },
    }),
  );
}

export interface CallHandoff {
  reason: HandoffReason;
  status: string;
  turns: HandoffTurn[];
}

/** What the bot handed over with the call, for the agent's call view and screen pop. */
export async function callHandoff(db: Pool | ClientBase, callId: string) {
  const { rows } = await db.query<CallHandoff>(
    'SELECT reason, status, turns FROM call.handoff_request WHERE call_id = $1',
    [callId],
  );
  return rows[0];
}
