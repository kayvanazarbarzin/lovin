import type { Access } from '@lavin/authz';
import type { CrmRepository } from '@lavin/crm-adapter';
import type { Kek } from '@lavin/settings';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { AiGateway } from '../ai/index.ts';
import type { AuditStore } from '../audit/index.ts';
import type { Embed } from '../knowledge/index.ts';

/** What ad platform connectors need (T-508): the KEK and the operator's internal hosts. */
export interface ConnectorDeps {
  kek: Kek;
  internalHosts?: readonly string[] | undefined;
}

export interface MarketingOptions {
  pool: Pool;
  audit: AuditStore;
  /** Public web origin: short links use it unless the tenant sets marketing.short_link_base_url. */
  webUrl: string;
  /** CRM for lead form submissions; without it public forms show but do not accept submissions. */
  crm?: CrmRepository | null;
  /** The installation's tenant (LAVIN_TENANT_ID): whose sitemap `/sitemap.xml` serves (T-513). */
  tenantId?: string | null;
  /** AI gateway for campaign suggestions (T-527); without it they answer 503 AI_NOT_CONFIGURED. */
  ai?: { gateway: AiGateway; embed: Embed } | null;
  /** KEK and internal hosts for ad platform connectors (T-508); without it their routes are off. */
  connectors?: ConnectorDeps | null;
}

/** The acting user, or null for a principal without a profile (refused by the caller). */
export function actorOf(request: FastifyRequest) {
  const access = request.access as Access;
  return access.userId ? { access, actorId: access.userId, correlationId: request.id } : null;
}
