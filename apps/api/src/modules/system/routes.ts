// GET /admin/system (T-351): health and version of the API, worker, gateways and engines; settings
// activated after this API process started that wait for a restart; a warning when the public base
// URL differs from LAVIN_WEB_URL; the last backup results (T-413). Installation-wide, so only a
// tenant-wide `admin.settings.view`.
import { grantsOf } from '@lavin/authz';
import { readIntegrationEndpoints } from '@lavin/settings';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import type { AuditStore } from '../audit/index.ts';
import { backupStatus, backupView } from './backup.ts';
import { checkComponents, type Component } from './checks.ts';

export interface SystemOptions {
  pool: Pool;
  audit: AuditStore;
  components: readonly Component[];
  /** When this API process started; later restart-only activations are pending. */
  startedAt: Date;
  webUrl: string;
}

const PERMISSION = 'admin.settings.view';

const systemView = z.object({
  checked_at: z.iso.datetime(),
  components: z.array(
    z.object({
      name: z.string(),
      kind: z.enum(['app', 'gateway', 'engine']),
      status: z.enum(['up', 'down', 'off']),
      version: z.string().nullable(),
    }),
  ),
  pending_restart: z.array(
    z.object({
      key: z.string(),
      label_fa: z.string(),
      version: z.int(),
      activated_at: z.iso.datetime(),
    }),
  ),
  public_base_url: z.object({
    value: z.string().nullable(),
    web_url: z.string(),
    differs: z.boolean(),
  }),
  backup: backupView,
});

interface PendingRow {
  key: string;
  label_fa: string;
  version: number;
  activated_at: Date;
}

async function pendingRestart(pool: Pool, tenantId: string, startedAt: Date) {
  const { rows } = await pool.query<PendingRow>(
    `SELECT v.key, d.label_fa, v.version, v.activated_at
       FROM conf.value v JOIN conf.definition d ON d.key = v.key
      WHERE d.requires_restart AND v.status = 'active' AND v.environment = 'prod'
        AND v.scope_id IS NULL AND (v.tenant_id = $1 OR v.tenant_id IS NULL)
        AND v.activated_at > $2
      ORDER BY v.activated_at`,
    [tenantId, startedAt],
  );
  return rows.map((row) => ({ ...row, activated_at: row.activated_at.toISOString() }));
}

async function publicBase(options: SystemOptions) {
  const value = (await readIntegrationEndpoints(options.pool)).publicBaseUrl;
  const trim = (url: string) => url.replace(/\/+$/, '');
  const differs = value !== null && trim(value) !== trim(options.webUrl);
  return { value, web_url: options.webUrl, differs };
}

export function systemRoutes(options: SystemOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags: ['admin'], response: { 200: systemView } };
    app.get(
      '/admin/system',
      { config: { permission: PERMISSION }, schema },
      async (request, reply) => {
        const access = request.access;
        if (!access) throw new Error('permission guard did not run');
        const tenantWide = grantsOf(access, PERMISSION)?.some((grant) => !grant.length) ?? false;
        if (!tenantWide)
          return sendDenied(options.audit, request, reply, { status: 403, action: PERMISSION });
        const [components, pending, base, backup] = await Promise.all([
          checkComponents(options.components),
          pendingRestart(options.pool, access.tenantId, options.startedAt),
          publicBase(options),
          backupStatus(options.pool),
        ]);
        return {
          checked_at: new Date().toISOString(),
          components,
          pending_restart: pending,
          public_base_url: base,
          backup,
        };
      },
    );
  };
}
