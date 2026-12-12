// Export API (T-331, `analytics.data.export`): `POST /reports/dashboard/exports` queues a CSV of a
// dashboard table or drilldown (202; the worker builds it), `GET …/{id}` shows its state and
// `POST …/{id}/url` gives a signed download link of ≤ 5 minutes while the export lives (410 once
// expired). Exports are private to the person who asked: anyone else gets 404. A forecast export
// (T-504) also needs `feature.sales.forecast` (else 404) and `sales.quota.view` (else 403); a
// cohort export (T-507) the same flag and `analytics.dashboard.view`.
import type { Access } from '@lavin/authz';
import { MAX_URL_SECONDS } from '@lavin/files';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit } from '../audit/index.ts';
import { forecastExportRefusal } from '../sales/index.ts';
import { cohortExportRefusal } from './cohort-sheet.ts';
import { exportRequest, exportView, toExportView } from './export-schemas.ts';
import { ownExport, queueExport, type ExportRow } from './exports.ts';
import { resolveFilters } from './filters.ts';
import { EXPORT, type AnalyticsOptions } from './options.ts';

const tags = ['analytics'];
const config = { permission: EXPORT } as const;
const params = z.object({ id: z.guid() });
const urlView = z.object({ url: z.url(), expires_at: z.iso.datetime() });

async function queue(
  options: AnalyticsOptions,
  access: Access,
  body: z.infer<typeof exportRequest>,
) {
  const filters = await resolveFilters(options.pool, access.tenantId, body);
  const query = {
    from: filters.from.toISOString(),
    to: filters.to.toISOString(),
    channel: filters.channel,
    campaign_id: filters.campaignId,
    team_id: filters.teamId,
    status: body.status ?? null,
    outcome: body.outcome ?? null,
    owner_id: body.owner_id ?? null,
    forecast: body.forecast ?? null,
    territory_id: body.territory_id ?? null,
  };
  return queueExport(options.pool, {
    tenantId: access.tenantId,
    userId: access.userId ?? '',
    report: body.report,
    query,
  });
}

async function signedUrl(options: AnalyticsOptions, access: Access, row: ExportRow) {
  const store = options.files?.store;
  if (!store || !row.object_key) return null;
  const day = row.created_at.toISOString().slice(0, 10);
  const url = await store.downloadUrl(row.object_key, {
    fileName: `${row.report}-${day}.csv`,
    seconds: MAX_URL_SECONDS,
  });
  await transaction(options.pool, (tx) =>
    writeAudit(tx, {
      tenant_id: access.tenantId,
      actor_type: 'user',
      actor_id: row.requested_by,
      action: 'analytics.data.download',
      entity_type: 'analytics.export',
      entity_id: row.id,
      outcome: 'success',
      changes: { report: row.report, row_count: row.row_count },
      correlation_id: row.id,
    }),
  );
  return { url, expires_at: new Date(Date.now() + MAX_URL_SECONDS * 1000).toISOString() };
}

const expired = (row: ExportRow) =>
  row.status === 'expired' || (row.expires_at !== null && row.expires_at.getTime() <= Date.now());

async function sendLink(
  options: AnalyticsOptions,
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const access = request.access as Access;
  const row = await ownExport(options.pool, {
    tenantId: access.tenantId,
    userId: access.userId ?? '',
    id: request.params.id,
  });
  if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: EXPORT });
  if (expired(row)) return sendProblem(request, reply, { status: 410, code: 'EXPORT_EXPIRED' });
  if (row.status !== 'done') {
    return sendProblem(request, reply, { status: 409, code: 'EXPORT_NOT_READY' });
  }
  const signed = await signedUrl(options, access, row);
  if (!signed) return sendProblem(request, reply, { status: 503, code: 'STORAGE_NOT_CONFIGURED' });
  return reply.send(signed);
}

export function exportRoutes(options: AnalyticsOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const create = { tags, body: exportRequest, response: { 202: exportView } };
    app.post('/reports/dashboard/exports', { config, schema: create }, async (request, reply) => {
      const access = request.access as Access;
      if (!access.userId)
        return sendDenied(options.audit, request, reply, { status: 403, action: EXPORT });
      const { report } = request.body;
      const refusal =
        (report === 'forecast' && (await forecastExportRefusal(options.pool, access))) ||
        (report === 'cohort' && (await cohortExportRefusal(options.pool, access)));
      if (refusal === 'disabled')
        return sendProblem(request, reply, { status: 404, code: 'FEATURE_DISABLED' });
      if (refusal === 'forbidden')
        return sendDenied(options.audit, request, reply, { status: 403, action: EXPORT });
      const row = await queue(options, access, request.body);
      return reply.code(202).send(toExportView(row));
    });
    const read = { tags, params, response: { 200: exportView } };
    app.get('/reports/dashboard/exports/:id', { config, schema: read }, async (request, reply) => {
      const access = request.access as Access;
      const row = await ownExport(options.pool, {
        tenantId: access.tenantId,
        userId: access.userId ?? '',
        id: request.params.id,
      });
      if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: EXPORT });
      return toExportView(row);
    });
    const link = { tags, params, response: { 200: urlView } };
    app.post('/reports/dashboard/exports/:id/url', { config, schema: link }, (request, reply) =>
      sendLink(options, request, reply),
    );
  };
}
