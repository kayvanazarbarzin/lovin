// Self-hosted short links (ADR-008 §2, PRD MKT-002, T-321): one per call to action of a touchpoint.
// The stored target already carries the UTM parameters (touchpoint UTM over the defaults: source =
// channel, campaign = campaign name), so the public redirect is one lookup. A click stores its time
// and whether the visitor looked like a bot, nothing about the person. The printed address is
// `<base>/l/<code>`: base = tenant setting, else the public base URL of the installation
// (`ops.public_base_url`, T-351), else LAVIN_WEB_URL.
import { randomInt } from 'node:crypto';
import type { Queryable } from '@lavin/events';
import { activeValues, PUBLIC_BASE_URL_KEY } from '@lavin/settings';
import type { ClientBase } from 'pg';
import type { CampaignRow } from './campaigns.ts';
import { EDIT, json, recordChange, type Actor } from './records.ts';
import type { TouchpointRow } from './touchpoints.ts';
import { normalizeUtm, withUtm, type Utm } from './utm.ts';

const SHORT_LINK_BASE_KEY = 'marketing.short_link_base_url';
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const SHORT_CODE = /^[0-9A-Za-z]{8}$/;

/** A random code of `length` letters and digits (also used for lead form codes). */
export const randomCode = (length: number) =>
  Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

export interface ShortLinkRow {
  id: string;
  campaign_id: string;
  touchpoint_id: string;
  code: string;
  target_url: string;
  utm: Utm;
  created_at: Date;
  clicks: number;
  bot_clicks: number;
}

const COLUMNS = 's.id, s.campaign_id, s.touchpoint_id, s.code, s.target_url, s.utm, s.created_at';

/**
 * The base printed links start with: the tenant's setting, else the installation's public base URL
 * (http/https only), else `fallback`.
 */
export async function shortLinkBase(db: Queryable, tenantId: string, fallback: string) {
  const keys = [SHORT_LINK_BASE_KEY, PUBLIC_BASE_URL_KEY];
  const values = await activeValues(db, tenantId, 'prod', keys);
  const base = keys
    .map((key) => values.get(key)?.value)
    .find((value): value is string => typeof value === 'string' && /^https?:\/\//u.test(value));
  return (base ?? fallback).replace(/\/+$/u, '');
}

export async function listShortLinks(db: Queryable, touchpointId: string) {
  const { rows } = await db.query<ShortLinkRow>(
    `SELECT ${COLUMNS},
            count(c.id) FILTER (WHERE NOT c.is_bot)::int AS clicks,
            count(c.id) FILTER (WHERE c.is_bot)::int AS bot_clicks
       FROM mktg.short_link s LEFT JOIN mktg.link_click c ON c.short_link_id = s.id
      WHERE s.touchpoint_id = $1
      GROUP BY s.id ORDER BY s.created_at, s.id`,
    [touchpointId],
  );
  return rows;
}

async function insertLink(tx: ClientBase, values: unknown[]) {
  // A clash of two random codes is unlikely but possible: try a few fresh ones.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { rows } = await tx.query<ShortLinkRow>(
      `INSERT INTO mktg.short_link AS s (tenant_id, business_unit_id, campaign_id, touchpoint_id,
                                         target_url, utm, created_by, code)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (code) DO NOTHING
       RETURNING ${COLUMNS}, 0 AS clicks, 0 AS bot_clicks`,
      [...values, randomCode(8)],
    );
    if (rows[0]) return rows[0];
  }
  throw new Error('no free short link code');
}

export async function createShortLink(
  tx: ClientBase,
  actor: Actor,
  input: { campaign: CampaignRow; touchpoint: TouchpointRow; targetUrl: string },
) {
  const { campaign, touchpoint } = input;
  const utm = normalizeUtm({
    source: touchpoint.channel,
    campaign: campaign.name,
    ...touchpoint.utm,
  });
  const row = await insertLink(tx, [
    actor.access.tenantId,
    campaign.business_unit_id,
    campaign.id,
    touchpoint.id,
    withUtm(input.targetUrl, utm),
    json(utm),
    actor.actorId,
  ]);
  await recordChange(tx, actor, {
    entity: 'short_link',
    action: EDIT,
    kind: 'created',
    id: row.id,
    version: 1,
    payload: {
      short_link_id: row.id,
      campaign_id: campaign.id,
      touchpoint_id: touchpoint.id,
      business_unit_id: campaign.business_unit_id,
      code: row.code,
    },
    changes: { created: true, touchpoint_id: touchpoint.id },
  });
  return row;
}

const BOT =
  /bot|crawl|spider|slurp|preview|fetch|facebookexternalhit|whatsapp|curl|wget|python|headless/iu;

/** Crawlers, link previews and scripts; a missing user agent counts as a bot too. */
export const isBot = (userAgent: string | undefined) => !userAgent || BOT.test(userAgent);

/** The target of `code` after recording one click, or null for an unknown code. */
export async function followLink(db: Queryable, input: { code: string; bot: boolean }) {
  const { rows } = await db.query<{ target_url: string }>(
    `WITH link AS (SELECT id, tenant_id, target_url FROM mktg.short_link WHERE code = $1),
          click AS (INSERT INTO mktg.link_click (tenant_id, short_link_id, is_bot)
                    SELECT tenant_id, id, $2 FROM link)
     SELECT target_url FROM link`,
    [input.code, input.bot],
  );
  return rows[0]?.target_url ?? null;
}
