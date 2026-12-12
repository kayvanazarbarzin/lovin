// AI campaign suggestions (T-527, AI-009): what the model is told (campaign, brief, segments it may
// pick, past results per channel), how its lines become steps, and the stored draft. A line is a
// step only when its channel is one offered, its day falls inside the campaign period, its segment
// code (if any) names an offered segment of that channel, and its text survives the claim guard.
import { toLatinDigits } from '@lavin/i18n';
import type { Queryable } from '@lavin/events';
import type { GeneratedCopy, PlanLine } from '../ai/index.ts';
import type { CampaignRow } from './campaigns.ts';
import { CHANNELS } from './touchpoints.ts';

export const SUGGESTED_CHANNELS = CHANNELS.filter((channel) => channel !== 'manual');
export const MAX_STEPS = 6;
const DAY_MS = 86_400_000;

export interface SegmentOption {
  version_id: string;
  name: string;
  channel: string;
}

export interface Step {
  channel: (typeof SUGGESTED_CHANNELS)[number];
  day: number;
  segment_version_id: string | null;
  text: string;
  flags: GeneratedCopy['flags'];
  removed: GeneratedCopy['removed'];
}

/** Provenance of the answer the steps come from (the shape of a draft version's `ai`). */
export interface SuggestionAi {
  prompt_key: string;
  prompt_version: number | null;
  model_version: string;
  trace_id: string;
  brand_core_version_id: string;
  brand_core_version: number;
  /** Every source offered, numbered as the steps cite them. */
  sources: GeneratedCopy['sources'];
  flags: string[];
  removed: GeneratedCopy['removed'];
}

export interface SuggestionRow {
  id: string;
  campaign_id: string;
  brand_id: string;
  brief: string;
  steps: Step[];
  ai: SuggestionAi;
  status: 'draft' | 'accepted' | 'rejected';
  created_by: string;
  created_at: Date;
  decided_by: string | null;
  decided_at: Date | null;
}

const COLUMNS = `s.id, s.campaign_id, s.brand_id, s.brief, s.steps, s.ai, s.status, s.created_by,
  s.created_at, s.decided_by, s.decided_at`;

export const periodDays = (campaign: Pick<CampaignRow, 'starts_at' | 'ends_at'>) =>
  Math.floor((campaign.ends_at.getTime() - campaign.starts_at.getTime()) / DAY_MS);

export const stepTime = (campaign: Pick<CampaignRow, 'starts_at'>, day: number) =>
  new Date(campaign.starts_at.getTime() + day * DAY_MS);

/** Published results of the campaign's business unit in the last 180 days, per channel. */
export async function pastResults(db: Queryable, campaign: { tenantId: string; unitId: string }) {
  const { rows } = await db.query<{ channel: string; posts: number } & Record<string, string>>(
    `SELECT a.provider AS channel, count(DISTINCT m.publication_id)::int AS posts,
            coalesce(sum(m.value) FILTER (WHERE m.metric = 'impressions'), 0)::text AS impressions,
            coalesce(sum(m.value) FILTER (WHERE m.metric = 'clicks'), 0)::text AS clicks,
            coalesce(sum(m.value) FILTER (WHERE m.metric = 'leads'), 0)::text AS leads
       FROM mktg.content_metric m JOIN chnl.account a ON a.id = m.account_id
      WHERE m.tenant_id = $1 AND m.business_unit_id = $2
        AND m.published_at >= now() - interval '180 days'
      GROUP BY a.provider ORDER BY 4 DESC, 1`,
    [campaign.tenantId, campaign.unitId],
  );
  return rows;
}

type Results = Awaited<ReturnType<typeof pastResults>>;

/** The task for the model (data inside the TASK block). */
export function planTask(input: {
  campaign: CampaignRow;
  brief: string;
  segments: SegmentOption[];
  results: Results;
}) {
  const segments = input.segments.map((s, index) => `S${index + 1} = ${s.name} (${s.channel})`);
  const results = input.results.map(
    (r) =>
      `${r.channel}: posts ${r.posts}, impressions ${r.impressions}, clicks ${r.clicks}, leads ${r.leads}`,
  );
  return [
    `campaign: ${input.campaign.name}`,
    `objective: ${input.campaign.objective}`,
    `period: ${periodDays(input.campaign)} days (day 0 is the first day)`,
    `brief: ${input.brief}`,
    `channels: ${SUGGESTED_CHANNELS.join(', ')}`,
    `segments (code = name (channel); a segment fits only its own channel): ${segments.join('; ') || '-'}`,
    `past results per channel, last 180 days: ${results.join('; ') || 'none yet'}`,
    `Write 2 to 4 steps, one per line, exactly as: channel | day | segment code or - | the message`,
  ].join('\n');
}

function stepOf(line: PlanLine, context: { days: number; segments: SegmentOption[] }) {
  const [rawChannel = '', rawDay = '', rawSegment = '-'] = line.fields;
  const channel = SUGGESTED_CHANNELS.find((name) => name === rawChannel.toLowerCase());
  const day = Number(toLatinDigits(rawDay));
  if (!channel || !Number.isInteger(day) || day < 0 || day > context.days) return null;
  const code = /^S(\d{1,2})$/iu.exec(toLatinDigits(rawSegment));
  const segment = code ? context.segments[Number(code[1]) - 1] : undefined;
  const text = line.copy.text.trim();
  if (!text) return null;
  return {
    channel,
    day,
    segment_version_id: segment?.channel === channel ? segment.version_id : null,
    text,
    flags: line.copy.flags,
    removed: line.copy.removed,
  } satisfies Step;
}

/** The usable steps, at most MAX_STEPS, in day order. */
export function stepsOf(lines: PlanLine[], context: { days: number; segments: SegmentOption[] }) {
  return lines
    .map((line) => stepOf(line, context))
    .filter((step): step is Step => step !== null)
    .slice(0, MAX_STEPS)
    .sort((a, b) => a.day - b.day);
}

export async function listSuggestions(db: Queryable, campaignId: string) {
  const { rows } = await db.query<SuggestionRow>(
    `SELECT ${COLUMNS} FROM mktg.campaign_suggestion s WHERE s.campaign_id = $1
      ORDER BY s.created_at DESC, s.id LIMIT 50`,
    [campaignId],
  );
  return rows;
}

export async function lockSuggestion(db: Queryable, input: { campaignId: string; id: string }) {
  const { rows } = await db.query<SuggestionRow>(
    `SELECT ${COLUMNS} FROM mktg.campaign_suggestion s WHERE s.id = $1 AND s.campaign_id = $2
      FOR UPDATE`,
    [input.id, input.campaignId],
  );
  return rows[0];
}

export async function insertSuggestion(
  db: Queryable,
  input: {
    tenantId: string;
    campaign: CampaignRow;
    brandId: string;
    brief: string;
    steps: Step[];
    ai: SuggestionRow['ai'];
    createdBy: string;
  },
) {
  const { rows } = await db.query<SuggestionRow>(
    `INSERT INTO mktg.campaign_suggestion AS s
       (tenant_id, business_unit_id, campaign_id, brand_id, brief, steps, ai, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`,
    [
      input.tenantId,
      input.campaign.business_unit_id,
      input.campaign.id,
      input.brandId,
      input.brief,
      JSON.stringify(input.steps),
      input.ai,
      input.createdBy,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error('suggestion not stored');
  return row;
}

export async function decideSuggestion(
  db: Queryable,
  input: { id: string; status: 'accepted' | 'rejected'; actorId: string },
) {
  const { rows } = await db.query<SuggestionRow>(
    `UPDATE mktg.campaign_suggestion AS s SET status = $2, decided_by = $3, decided_at = now()
      WHERE s.id = $1 AND s.status = 'draft' RETURNING ${COLUMNS}`,
    [input.id, input.status, input.actorId],
  );
  const row = rows[0];
  if (!row) throw new Error('suggestion not decided');
  return row;
}
