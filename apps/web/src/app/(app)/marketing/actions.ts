'use server';
// BFF actions of the marketing pages (T-326): they check the shape, build the API body and forward
// with the session's token; the API decides scope, stage, version and every rule.
import {
  campaignBody,
  leadFormBody,
  touchpointBody,
  UTM_PARTS,
  workspaceBody,
  type AudiencePreview,
  type Campaign,
  type CampaignForm,
  type LeadForm,
  type LeadFormForm,
  type ShortLink,
  type Touchpoint,
  type TouchpointForm,
  type Workspace,
  type WorkspaceForm,
} from '../../../features/marketing/campaign-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
const strings = (form: object, keys: readonly string[]) =>
  keys.every((key) => typeof (form as Record<string, unknown>)[key] === 'string');
const PERIOD = ['name', 'starts_at', 'ends_at', 'budget'];

export async function createWorkspace(form: WorkspaceForm): Promise<Outcome<Workspace>> {
  if (!strings(form, [...PERIOD, 'business_unit_id', 'goal', 'market'])) return invalid;
  const body = workspaceBody(form);
  return body.ok ? callApi('/marketing/workspaces', post(body.value)) : invalid;
}

export async function createCampaign(form: CampaignForm): Promise<Outcome<Campaign>> {
  if (!strings(form, [...PERIOD, 'workspace_id', 'objective'])) return invalid;
  const body = campaignBody(form);
  return body.ok ? callApi('/campaigns', post(body.value)) : invalid;
}

/** Sends a draft or rejected campaign for approval under its version (stale → 412). */
export async function submitCampaign(id: string, version: number): Promise<Outcome<Campaign>> {
  if (!UUID.test(id) || !Number.isInteger(version)) return invalid;
  return callApi(`/campaigns/${id}/submit`, {
    method: 'POST',
    headers: { 'if-match': `"${version}"` },
  });
}

const TOUCHPOINT_KEYS = [
  'channel',
  'channel_account_id',
  'content_draft_id',
  'segment_version_id',
  'chat_id',
  'day',
  'time',
  ...UTM_PARTS.map((part) => `utm_${part}`),
];

export async function addTouchpoint(
  campaignId: string,
  form: TouchpointForm,
): Promise<Outcome<Touchpoint>> {
  if (!UUID.test(campaignId) || !strings(form, TOUCHPOINT_KEYS)) return invalid;
  const body = touchpointBody(form);
  return body.ok ? callApi(`/campaigns/${campaignId}/touchpoints`, post(body.value)) : invalid;
}

export async function addShortLink(input: {
  campaignId: string;
  touchpointId: string;
  targetUrl: string;
}): Promise<Outcome<ShortLink>> {
  const { campaignId, touchpointId, targetUrl } = input;
  if (!UUID.test(campaignId) || !UUID.test(touchpointId) || typeof targetUrl !== 'string')
    return invalid;
  const path = `/campaigns/${campaignId}/touchpoints/${touchpointId}/short-links`;
  return callApi(path, post({ target_url: targetUrl.trim() }));
}

export async function addLeadForm(
  campaignId: string,
  form: LeadFormForm,
): Promise<Outcome<LeadForm>> {
  if (!UUID.test(campaignId) || !strings(form, ['title', 'consent_text'])) return invalid;
  if (typeof form.fields !== 'object' || form.fields === null) return invalid;
  const body = leadFormBody(form);
  return body.ok ? callApi(`/campaigns/${campaignId}/lead-forms`, post(body.value)) : invalid;
}

/** Who a saved segment's current version reaches now (counts; a sample without PII if not allowed). */
export async function previewSegment(segmentId: string): Promise<Outcome<AudiencePreview>> {
  if (!UUID.test(segmentId)) return invalid;
  return callApi(`/marketing/segments/${segmentId}/preview`);
}
