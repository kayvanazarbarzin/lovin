// Deciding an AI campaign suggestion (T-527): accept turns every step into a touchpoint of the
// campaign with its copy as a new AI content draft (the plan must still be editable); reject only
// marks it. Either way the suggestion is decided once, by someone who may edit the campaign, and
// audited. Nothing is sent: the touchpoints run only after campaign approval, and their drafts only
// after a person's own version passes content review.
import type { ClientBase } from 'pg';
import type { GeneratedCopy } from '../ai/index.ts';
import { writeAudit } from '../audit/index.ts';
import { campaignBrand, startAiDrafts } from '../content/index.ts';
import { EDITABLE, findCampaign, type CampaignRow } from './campaigns.ts';
import { EDIT, type Actor } from './records.ts';
import { findVersion } from './segments.ts';
import {
  decideSuggestion,
  lockSuggestion,
  stepTime,
  type Step,
  type SuggestionRow,
} from './suggestions.ts';
import { createTouchpoint } from './touchpoints.ts';

export type Decision =
  | { kind: 'decided'; row: SuggestionRow; touchpointIds: string[]; draftIds: string[] }
  | { kind: 'missing' | 'locked' | 'already_decided' }
  | { kind: 'invalid'; code: string };

const formatOf = (channel: Step['channel']): 'email' | 'article' | 'caption' =>
  channel === 'email' ? 'email' : channel === 'website' ? 'article' : 'caption';

const copyOf = (suggestion: SuggestionRow, step: Step): GeneratedCopy => ({
  promptKey: suggestion.ai.prompt_key,
  promptVersion: suggestion.ai.prompt_version,
  modelVersion: suggestion.ai.model_version,
  traceId: suggestion.ai.trace_id,
  sources: suggestion.ai.sources,
  text: step.text,
  flags: step.flags,
  removed: step.removed,
});

async function audit(tx: ClientBase, actor: Actor, row: SuggestionRow, touchpointIds: string[]) {
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: EDIT,
    entity_type: 'marketing.campaign_suggestion',
    entity_id: row.id,
    changes: { status: row.status, campaign_id: row.campaign_id, touchpoint_ids: touchpointIds },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
}

/** Segment versions the caller can no longer see refuse the whole acceptance. */
async function segmentsVisible(tx: ClientBase, actor: Actor, steps: Step[]) {
  for (const step of steps) {
    const versionId = step.segment_version_id;
    if (versionId && !(await findVersion(tx, actor.access, { versionId }))) return false;
  }
  return true;
}

async function createSteps(
  tx: ClientBase,
  actor: Actor,
  input: { campaign: CampaignRow; suggestion: SuggestionRow; draftIds: string[] },
) {
  const ids: string[] = [];
  for (const [index, step] of input.suggestion.steps.entries()) {
    const fields = {
      ...{ channel: step.channel, channel_account_id: null, chat_id: null, utm: {} },
      content_draft_id: input.draftIds[index] ?? null,
      segment_version_id: step.segment_version_id,
      scheduled_at: stepTime(input.campaign, step.day),
    };
    const created = await createTouchpoint(tx, actor, { campaign: input.campaign, fields });
    if (created.kind !== 'created') throw new Error(`suggested step refused: ${created.code}`);
    ids.push(created.row.id);
  }
  return ids;
}

async function accept(
  tx: ClientBase,
  actor: Actor,
  input: { campaign: CampaignRow; suggestion: SuggestionRow },
): Promise<Decision> {
  const { campaign, suggestion } = input;
  const brand = await campaignBrand(tx, actor.access, suggestion.brand_id);
  if (brand === 'missing') return { kind: 'missing' };
  if (brand === 'no_core') return { kind: 'invalid', code: 'NO_APPROVED_BRAND_CORE' };
  if (!(await segmentsVisible(tx, actor, suggestion.steps)))
    return { kind: 'invalid', code: 'UNKNOWN_SEGMENT_VERSION' };
  const core = {
    id: suggestion.ai.brand_core_version_id,
    number: suggestion.ai.brand_core_version,
  };
  const items = suggestion.steps.map((step) => ({
    title: `${campaign.name} · ${step.channel}`.slice(0, 200),
    format: formatOf(step.channel),
    copy: copyOf(suggestion, step),
  }));
  const draftIds = await startAiDrafts(tx, actor, {
    ...{ brand: brand.brand, core, campaignId: campaign.id, items },
  });
  const touchpointIds = await createSteps(tx, actor, { campaign, suggestion, draftIds });
  const row = await decideSuggestion(tx, {
    ...{ id: suggestion.id, status: 'accepted' },
    actorId: actor.actorId,
  });
  await audit(tx, actor, row, touchpointIds);
  return { kind: 'decided', row, touchpointIds, draftIds };
}

export async function decide(
  tx: ClientBase,
  actor: Actor,
  input: { campaignId: string; id: string; status: 'accepted' | 'rejected' },
): Promise<Decision> {
  const lock = { id: input.campaignId, permission: EDIT, lock: true };
  const campaign = await findCampaign(tx, actor.access, lock);
  const suggestion = campaign && (await lockSuggestion(tx, input));
  if (!campaign || !suggestion) return { kind: 'missing' };
  if (suggestion.status !== 'draft') return { kind: 'already_decided' };
  if (input.status === 'accepted') {
    if (!EDITABLE.has(campaign.status)) return { kind: 'locked' };
    return accept(tx, actor, { campaign, suggestion });
  }
  const row = await decideSuggestion(tx, {
    id: suggestion.id,
    status: 'rejected',
    actorId: actor.actorId,
  });
  await audit(tx, actor, row, []);
  return { kind: 'decided', row, touchpointIds: [], draftIds: [] };
}
