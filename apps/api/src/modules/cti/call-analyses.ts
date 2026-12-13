// Call analyses as people see them (T-523, PRD CTI-008 / AI-009): the analyses of one call or of the
// calls of one case, in the caller's cti.recording.view scope on the call (the transcript's rule),
// and a person's decision on a complaint suggestion. Only `open_case` opens a case — through the
// support module's case starter, linked to the call both ways — and only for a call the model read
// as a complaint that is not linked to anything yet; like the automatic follow-up, the case gets the
// caller's contact and a survey score the call already has. `dismiss` records the no. Both are audited.
import { t } from '@lavin/i18n';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import { openCase } from '../support/index.ts';
import type { Access } from '@lavin/authz';
import { callScope } from './call-scope.ts';
import { scoreLinkedCase } from './call-survey.ts';
import { RECORDING_VIEW, TRANSCRIPT_FROM, TRANSCRIPT_LIVE } from './call-transcripts.ts';
import { agentTeam, lockCall } from './follow-up.ts';

type Queryable = Pick<ClientBase, 'query'>;

export interface CallAnalysisRow {
  id: string;
  tenant_id: string;
  call_id: string;
  transcript_id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  error: string | null;
  transcript_version: number;
  summary: string | null;
  sentiment: 'positive' | 'neutral' | 'negative' | null;
  complaint: boolean | null;
  ai: Record<string, unknown> | null;
  decision: 'case_opened' | 'dismissed' | null;
  case_id: string | null;
  decided_by: string | null;
  decided_at: Date | null;
  version: number;
  updated_at: Date;
}

const COLUMNS = `a.id, a.tenant_id, a.call_id, a.transcript_id, a.status, a.error,
  a.transcript_version, a.summary, a.sentiment, a.complaint, a.ai, a.decision, a.case_id,
  a.decided_by, a.decided_at, a.version::int AS version, a.updated_at`;
const FROM = `${TRANSCRIPT_FROM} JOIN call.analysis a ON a.transcript_id = t.id`;

/** The analyses of a call (`callId`) or of the calls a case is linked to (`caseId`). */
export async function listCallAnalyses(
  db: Queryable,
  access: Access,
  input: { callId: string | null; caseId: string | null },
) {
  const scope = callScope(access, RECORDING_VIEW, 3);
  const { rows } = await db.query<CallAnalysisRow>(
    `SELECT DISTINCT ${COLUMNS}
       FROM ${FROM}
      WHERE ${TRANSCRIPT_LIVE}
        AND (a.call_id = $1::uuid
             OR a.case_id = $2::uuid
             OR (c.related_type = 'case' AND c.related_id = $2::uuid::text))
        AND ${scope.text}
      ORDER BY a.updated_at DESC LIMIT 50`,
    [input.callId, input.caseId, ...scope.values],
  );
  return rows;
}

interface Locked extends CallAnalysisRow {
  related_id: string | null;
  agent_user_id: string | null;
  caller_number: string | null;
}

async function lockAnalysis(tx: Queryable, access: Access, id: string) {
  const scope = callScope(access, RECORDING_VIEW, 2);
  const { rows } = await tx.query<Locked>(
    `SELECT ${COLUMNS}, c.related_id, c.agent_user_id, c.caller_number
       FROM ${FROM}
      WHERE a.id = $1 AND ${TRANSCRIPT_LIVE} AND ${scope.text}
      LIMIT 1 FOR UPDATE OF a, c`,
    [id, ...scope.values],
  );
  return rows[0];
}

export type Decision = 'open_case' | 'dismiss';
export interface Decider {
  access: Access;
  actorId: string;
  correlationId: string;
}
export type Decided =
  | { kind: 'done'; analysis: CallAnalysisRow }
  | { kind: 'missing' | 'stale' | 'not_ready' | 'decided' | 'no_complaint' | 'linked' };

async function openCaseFor(tx: ClientBase, who: Decider, found: Locked) {
  const call = await lockCall(tx, found.tenant_id, found.call_id);
  const opened = await openCase(tx, {
    tenantId: found.tenant_id,
    title: t('cti.followUp.complaintTitle', {
      caller: found.caller_number ?? t('cti.followUp.unknownCaller'),
    }),
    source: 'phone',
    sourceRef: found.call_id,
    ...(call?.contact_ref ? { crmContactId: call.contact_ref } : {}),
    teamId: await agentTeam(tx, found.agent_user_id),
    assigneeId: found.agent_user_id,
    actor: { type: 'user', id: who.actorId },
    correlationId: who.correlationId,
  });
  await tx.query(
    `UPDATE call.call SET related_type = 'case', related_id = $2, identity_id = COALESCE(identity_id, $3)
      WHERE id = $1 AND related_id IS NULL`,
    [found.call_id, opened.id, call?.identity_id ?? null],
  );
  // A survey answered before the case existed (T-521) scores it now.
  if (call)
    await scoreLinkedCase(
      tx,
      { ...call, related_type: 'case', related_id: opened.id },
      who.correlationId,
    );
  return opened.id;
}

function refusal(found: Locked | undefined, input: { version: number; decision: Decision }) {
  if (!found) return 'missing';
  if (found.version !== input.version) return 'stale';
  if (found.status !== 'done') return 'not_ready';
  if (found.decision) return 'decided';
  if (input.decision === 'open_case' && !found.complaint) return 'no_complaint';
  if (input.decision === 'open_case' && found.related_id) return 'linked';
  return null;
}

/** A person's answer to the analysis' complaint suggestion (If-Match `version`). */
export async function decideCallAnalysis(
  tx: ClientBase,
  who: Decider,
  input: { id: string; version: number; decision: Decision },
): Promise<Decided> {
  const found = await lockAnalysis(tx, who.access, input.id);
  const refused = refusal(found, input);
  if (refused || !found) return { kind: refused ?? 'missing' };
  const caseId = input.decision === 'open_case' ? await openCaseFor(tx, who, found) : null;
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE call.analysis SET decision = $2, case_id = $3, decided_by = $4, decided_at = now(),
            version = version + 1, updated_at = now() WHERE id = $1 RETURNING id`,
    [found.id, caseId ? 'case_opened' : 'dismissed', caseId, who.actorId],
  );
  await writeAudit(tx, {
    tenant_id: found.tenant_id,
    actor_type: 'user',
    actor_id: who.actorId,
    action: 'cti.call_analysis.decided',
    entity_type: 'cti.call_analysis',
    entity_id: found.id,
    changes: { decision: input.decision, case_id: caseId },
    outcome: 'success',
    correlation_id: who.correlationId,
  });
  const analysis = rows[0] && (await lockAnalysis(tx, who.access, rows[0].id));
  return analysis ? { kind: 'done', analysis } : { kind: 'missing' };
}
