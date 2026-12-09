// Shared Jalali calendar (PRD MKT-004, CNT-010, T-323). `GET /calendar/items?from&to` merges campaign
// touchpoints (marketing.campaign.view scope) and dated content publications (content.draft.view
// scope) in [from, to) — at most 62 days, else 422 RANGE_INVALID — ordered by time, and lists
// approved content still without a time (`unscheduled`). Each source applies its own scope, so rows
// outside it are absent; a caller with neither permission gets 403 + audit. `editable` tells the
// client it may move the item through its owner: the touchpoint PATCH or the content schedule move
// (a BPM transition). This module only reads.
import { hasPermission, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { calendarContent, unscheduledContent, type ContentItemRow } from '../content/index.ts';
import {
  calendarTouchpoints,
  visibleCampaignNames,
  type TouchpointItemRow,
} from '../marketing/index.ts';

export interface CalendarOptions {
  pool: Pool;
  audit: AuditStore;
}

const CAMPAIGN_VIEW = 'marketing.campaign.view';
const DRAFT_VIEW = 'content.draft.view';
const MAX_RANGE_MS = 62 * 86_400_000;
const iso = z.iso.datetime({ offset: true });
const query = z.object({ from: iso, to: iso });
const item = z.object({
  kind: z.enum(['touchpoint', 'content']),
  /** Touchpoint id, or the content review id. */
  id: z.guid(),
  title: z.string(),
  starts_at: z.iso.datetime().nullable(),
  status: z.string(),
  version: z.number().int(),
  editable: z.boolean(),
  campaign: z.object({ id: z.guid(), name: z.string() }).nullable(),
  channel: z.string().nullable(),
  format: z.string().nullable(),
  draft_id: z.guid().nullable(),
});
const itemsView = z.object({ items: z.array(item), unscheduled: z.array(item) });
type Item = z.infer<typeof item>;

const fromTouchpoint = (row: TouchpointItemRow): Item => ({
  kind: 'touchpoint',
  id: row.id,
  title: row.campaign_name,
  starts_at: row.scheduled_at.toISOString(),
  status: row.status,
  version: Number(row.version),
  editable: row.editable,
  campaign: { id: row.campaign_id, name: row.campaign_name },
  channel: row.channel,
  format: null,
  draft_id: row.content_draft_id,
});

const fromContent = (row: ContentItemRow, names: Map<string, string>): Item => {
  const name = row.campaign_id ? names.get(row.campaign_id) : undefined;
  return {
    kind: 'content',
    id: row.review_id,
    title: row.title,
    starts_at: row.publish_at?.toISOString() ?? null,
    status: row.status,
    version: Number(row.version),
    editable: row.editable,
    campaign: row.campaign_id && name !== undefined ? { id: row.campaign_id, name } : null,
    channel: null,
    format: row.format,
    draft_id: row.draft_id,
  };
};

async function contentItems(pool: Pool, access: Access, range: { from: Date; to: Date }) {
  if (!hasPermission(access, DRAFT_VIEW)) return { dated: [], unscheduled: [] };
  const [dated, unscheduled] = await Promise.all([
    calendarContent(pool, access, range),
    unscheduledContent(pool, access),
  ]);
  const ids = [...dated, ...unscheduled].flatMap((row) => row.campaign_id ?? []);
  const names = await visibleCampaignNames(pool, access, [...new Set(ids)]);
  const view = (row: ContentItemRow) => fromContent(row, names);
  return { dated: dated.map(view), unscheduled: unscheduled.map(view) };
}

const byTime = (a: Item, b: Item) =>
  (a.starts_at ?? '').localeCompare(b.starts_at ?? '') || a.id.localeCompare(b.id);

export function calendarRoutes(options: CalendarOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags: ['calendar'], querystring: query, response: { 200: itemsView } };
    const config = { permission: 'authenticated' } as const;
    app.get('/calendar/items', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const campaigns = hasPermission(access, CAMPAIGN_VIEW);
      if (!campaigns && !hasPermission(access, DRAFT_VIEW))
        return sendDenied(options.audit, request, reply, { status: 403, action: CAMPAIGN_VIEW });
      const range = { from: new Date(request.query.from), to: new Date(request.query.to) };
      const span = range.to.getTime() - range.from.getTime();
      if (span <= 0 || span > MAX_RANGE_MS)
        return sendProblem(request, reply, { status: 422, code: 'RANGE_INVALID' });
      const [touchpoints, content] = await Promise.all([
        campaigns ? calendarTouchpoints(options.pool, access, range) : [],
        contentItems(options.pool, access, range),
      ]);
      const items = [...touchpoints.map(fromTouchpoint), ...content.dated].sort(byTime);
      return { items, unscheduled: content.unscheduled };
    });
  };
}
