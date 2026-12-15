// Shared request helpers of the channel account routes.
import type { Access } from '@lavin/authz';
import type { BotProvider } from '@lavin/channel-gateway';
import { PLUGIN_WEBHOOK_PATH } from '@lavin/http';
import { readIntegrationEndpoints, type Kek } from '@lavin/settings';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { adapterPlugin } from '../plugin-drivers/index.ts';
import { CONFIGURE, findAccount, type AccountRow } from './accounts.ts';
import type { Actor } from './changes.ts';
import type * as schema from './schema.ts';

export interface ConnectionOptions {
  /** Bot API base URL per provider from `.env`; `channels.bot_api_urls` wins (T-350). Kavenegar
   * (T-531): only tests and development set one. */
  baseUrls?: Partial<Record<BotProvider | 'kavenegar', string>>;
  /** `host:port` entries an admin-defined SMS panel may use on http or private addresses
   * (LAVIN_INTERNAL_HOSTS, set by the operator). */
  internalHosts?: readonly string[];
}

export interface ChannelOptions {
  pool: Pool;
  audit: AuditStore;
  kek: Kek;
  /** Public base URL of the channel ingress from `.env`; shown as each webhook account's
   * `webhook_url` unless `ops.public_base_url` is active (T-350). */
  publicUrl?: string;
  connection?: ConnectionOptions;
  /** Base URL of a plugin's adapter routes; default its proxy on `lavin-plugin-adapters` (tests
   * pass a stub). The address comes from the plugin id, never from an admin. */
  pluginAdapterUrl?: (pluginId: string) => string;
}

/** Base of webhook URLs: the active `ops.public_base_url`, else `.env`. */
export async function webhookBase(options: ChannelOptions): Promise<string | undefined> {
  return (await readIntegrationEndpoints(options.pool)).publicBaseUrl ?? options.publicUrl;
}

export function toView(
  account: AccountRow,
  publicUrl?: string,
): z.infer<typeof schema.accountView> {
  const webhook = publicUrl && account.mode === 'webhook';
  return {
    id: account.id,
    provider: account.provider,
    display_name: account.display_name,
    mode: account.mode,
    status: account.status,
    health: account.health,
    version: account.config_version,
    pending_version: account.pending_version,
    ...(webhook
      ? {
          webhook_url: `${publicUrl.replace(/\/$/, '')}/api/v1/channels/${account.provider}/webhook/${account.alias}`,
        }
      : {}),
    ...(account.plugin_id
      ? {
          plugin_id: account.plugin_id,
          webhook_path: `${PLUGIN_WEBHOOK_PATH}/${account.alias}`,
        }
      : {}),
    credential_fingerprint: account.credential_fingerprint,
    capabilities: account.capabilities as z.infer<typeof schema.accountView>['capabilities'],
  };
}

/** The stored form of a credential: Bale → the token, email → the settings JSON. */
export function credentialText(credentials: { token: string } | object): string {
  return 'token' in credentials && typeof credentials.token === 'string'
    ? credentials.token
    : JSON.stringify(credentials);
}

export function actorOf(request: FastifyRequest): Actor | null {
  const access = request.access as Access;
  return access.userId ? { access, actorId: access.userId, correlationId: request.id } : null;
}

type IdRequest = FastifyRequest<{ Params: { id: string } }>;

/** The account in CONFIGURE scope, locked, or a sent 404. */
export async function lockedAccount(
  options: ChannelOptions,
  context: { tx: Parameters<typeof findAccount>[0]; request: IdRequest; reply: FastifyReply },
) {
  const { tx, request, reply } = context;
  const access = request.access as Access;
  const id = request.params.id;
  const account = await findAccount(tx, { access, id, permission: CONFIGURE, lock: true });
  if (!account) await sendDenied(options.audit, request, reply, { status: 404, action: CONFIGURE });
  return account;
}

/** The plugin as this tenant's channel driver, or a sent 422 (unknown, not enabled, no adapter). */
export async function channelPlugin(
  options: ChannelOptions,
  context: { request: FastifyRequest; reply: FastifyReply; tenantId: string; pluginId: string },
) {
  const { request, reply, tenantId, pluginId } = context;
  const plugin = await adapterPlugin(options.pool, { tenantId, pluginId, kind: 'channel' });
  if (typeof plugin !== 'string') return plugin;
  await sendProblem(request, reply, { status: 422, code: plugin });
  return null;
}
