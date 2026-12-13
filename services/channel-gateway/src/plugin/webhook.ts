// Inbound messages from a channel plugin (T-548, docs/api/plugin-adapter.yaml): `POST
// /api/v1/channels/plugin/webhook/{alias}`. Order matters: (1) the account by alias, only while its
// plugin is enabled for the tenant (404), (2) the HMAC signature over the raw body with the
// account's webhook secret (401), before anything is parsed, (3) the `webhook` capability declared
// by the manifest and verified on the account (403), (4) the body (400), (5) idempotent store.
import { PLUGIN_WEBHOOK_PATH, verifySignature } from '@lavin/http';
import { readSecret, type Kek } from '@lavin/settings';
import type { FastifyReply } from 'fastify';
import type { IncomingHttpHeaders } from 'node:http';
import type { Pool } from 'pg';
import { capabilityRefusal } from '../connector.ts';
import { storeInbound, type ChannelAccount } from '../inbound.ts';
import { declaredChannelCapabilities, pluginInbound, type PluginInbound } from './connector.ts';
import { findPluginAccount, type PluginAccountRow } from './account.ts';

export interface PluginWebhookRequest {
  alias: string;
  headers: IncomingHttpHeaders;
  body: string;
}

const pathOf = (alias: string) => `${PLUGIN_WEBHOOK_PATH}/${encodeURIComponent(alias)}`;

async function verified(
  deps: { pool: Pool; kek: Kek },
  row: PluginAccountRow,
  request: PluginWebhookRequest,
) {
  const secret = await readSecret(deps.pool, deps.kek, {
    tenantId: row.tenant_id,
    name: row.secret_name,
  });
  if (!secret) return false;
  const signed = { method: 'POST', path: pathOf(request.alias), body: request.body };
  return verifySignature(secret, request.headers, signed);
}

async function store(pool: Pool, account: ChannelAccount, inbound: PluginInbound) {
  let stored = 0;
  for (const message of inbound.messages) {
    const result = await storeInbound(pool, account, {
      chatId: message.chat_id,
      externalId: `${message.chat_id}:${message.message_id}`,
      senderId: message.sender_id,
      text: message.text,
      attachments: [],
      date: message.date,
    });
    if (result.stored) stored += 1;
  }
  return { ok: true, stored, duplicates: inbound.messages.length - stored };
}

export async function pluginWebhook(
  deps: { pool: Pool; kek: Kek },
  request: PluginWebhookRequest,
  reply: FastifyReply,
) {
  const row = await findPluginAccount(deps.pool, { alias: request.alias }, 'webhook_secret_ref');
  if (!row) return reply.code(404).send();
  if (!(await verified(deps, row, request))) return reply.code(401).send();
  const inbound = pluginInbound(declaredChannelCapabilities(row.declared));
  if (capabilityRefusal(inbound, row.capabilities, 'webhook')) return reply.code(403).send();
  let json: unknown;
  try {
    json = JSON.parse(request.body);
  } catch {
    return reply.code(400).send();
  }
  const messages = inbound.receive(json);
  if (!messages) return reply.code(400).send();
  const account: ChannelAccount = { id: row.id, tenantId: row.tenant_id, provider: 'plugin' };
  return reply.code(200).send(await store(deps.pool, account, messages));
}
