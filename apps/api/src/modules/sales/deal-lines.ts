// Product lines of a deal (T-554, SALE-011; owner 2026-12-16): products come from the ERP products
// synced by T-509 (`sale.erp_record`); the ERP price and currency are copied when a line is added,
// the seller sets quantity and a discount percent per line, and all lines share one currency.
// Totals are computed in SQL numeric. A save replaces the set under If-Match and writes the audit
// row and `sale.deal_lines.changed.v1` in the same transaction; the worker then copies the net
// total to the deal's amount (deal-amount.ts).
import type { Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import { normalizePersian } from '@lavin/i18n';
import { readSalesVat } from '@lavin/settings';
import type { ClientBase, Pool } from 'pg';
import { z } from 'zod';
import { writeAudit } from '../audit/index.ts';

export const DEAL_LINES_EVENT = 'sale.deal_lines.changed.v1';

/** At most 3 decimals (quantity) or 2 (percent), checked on scaled integers to avoid float drift. */
const decimals = (places: number) => (value: number) =>
  Math.abs(value * 10 ** places - Math.round(value * 10 ** places)) < 1e-6;

export const dealLinesPut = z.strictObject({
  lines: z
    .array(
      z.strictObject({
        product_id: z.string().trim().min(1).max(500),
        quantity: z.number().positive().max(1e9).refine(decimals(3), 'at most 3 decimals'),
        discount_percent: z.number().min(0).max(100).refine(decimals(2)).default(0),
      }),
    )
    .max(200),
});
export type DealLinesPut = z.infer<typeof dealLinesPut>;

export const dealLine = z.object({
  line_no: z.int(),
  product_id: z.string(),
  name: z.string(),
  code: z.string().nullable(),
  unit: z.string().nullable(),
  quantity: z.number(),
  unit_price: z.number(),
  discount_percent: z.number(),
  net: z.number(),
});
export const dealLines = z.object({
  deal_id: z.guid(),
  version: z.int(),
  currency: z.string().nullable(),
  lines: z.array(dealLine),
  net_total: z.number(),
  vat_percent: z.number(),
  vat: z.number(),
  gross_total: z.number(),
});
export type DealLines = z.infer<typeof dealLines>;

export class DealLinesError extends Error {
  readonly status: 412 | 422;
  readonly code: string;
  constructor(status: 412 | 422, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

type Db = ClientBase | Pool;
const NET = 'round(quantity * unit_price * (100 - discount_percent) / 100, 2)';

export async function readDealLines(db: Db, tenantId: string, dealId: string): Promise<DealLines> {
  const vat = await readSalesVat(db, tenantId);
  const { rows: sets } = await db.query<{
    version: number;
    currency: string | null;
    net_total: number;
    vat: number;
    gross_total: number;
  }>(
    `SELECT version, currency, net_total::float8 AS net_total,
            round(net_total * $3 / 100, 2)::float8 AS vat,
            (net_total + round(net_total * $3 / 100, 2))::float8 AS gross_total
       FROM sale.deal_line_set WHERE tenant_id = $1 AND deal_id = $2`,
    [tenantId, dealId, vat.percent],
  );
  const { rows: lines } = await db.query<z.infer<typeof dealLine>>(
    `SELECT line_no, product_id, name, code, unit, quantity::float8 AS quantity,
            unit_price::float8 AS unit_price, discount_percent::float8 AS discount_percent,
            ${NET}::float8 AS net
       FROM sale.deal_line WHERE tenant_id = $1 AND deal_id = $2 ORDER BY line_no`,
    [tenantId, dealId],
  );
  const set = sets[0];
  return {
    deal_id: dealId,
    version: set?.version ?? 0,
    currency: set?.currency ?? null,
    lines,
    net_total: set?.net_total ?? 0,
    vat_percent: vat.percent,
    vat: set?.vat ?? 0,
    gross_total: set?.gross_total ?? 0,
  };
}

/** An ERP price text as a number (`1,200,000`, Persian digits); null when it is not a price. */
export function priceOf(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const plain = normalizePersian(String(value))
    .replace(/[,٬\s]/gu, '')
    .replace('٫', '.');
  return /^\d{1,18}(\.\d{1,2})?$/u.test(plain) ? Number(plain) : null;
}

const textOf = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, 500) : null;

export interface Product {
  name: string;
  code: string | null;
  unit: string | null;
  price: number | null;
  currency: string | null;
}

/** The live ERP products with these ids, by id. */
export async function productsOf(db: Db, tenantId: string, ids: string[]) {
  const { rows } = await db.query<{ external_id: string; fields: Record<string, unknown> }>(
    `SELECT external_id, fields FROM sale.erp_record
      WHERE tenant_id = $1 AND entity = 'product' AND external_id = ANY($2) AND NOT deleted`,
    [tenantId, ids],
  );
  return new Map(rows.map((row) => [row.external_id, productFrom(row)]));
}

/** A synced ERP product row as a line's product. */
export function productFrom(row: {
  external_id: string;
  fields: Record<string, unknown>;
}): Product {
  return {
    name: textOf(row.fields['name']) ?? row.external_id,
    code: textOf(row.fields['code']),
    unit: textOf(row.fields['unit']),
    price: priceOf(row.fields['price']),
    currency: textOf(row.fields['currency'])?.slice(0, 20) ?? null,
  };
}

/** The products already on the deal, with the price and currency copied when they were added. */
async function keptProducts(tx: ClientBase, tenantId: string, dealId: string) {
  const { rows } = await tx.query<Product & { product_id: string }>(
    `SELECT l.product_id, l.name, l.code, l.unit, l.unit_price::float8 AS price, s.currency
       FROM sale.deal_line l JOIN sale.deal_line_set s USING (tenant_id, deal_id)
      WHERE l.tenant_id = $1 AND l.deal_id = $2`,
    [tenantId, dealId],
  );
  return new Map(rows.map(({ product_id, ...product }) => [product_id, product]));
}

export interface SaveDealLines {
  access: Access;
  dealId: string;
  version: number;
  input: DealLinesPut;
  correlationId: string;
}

type Line = DealLinesPut['lines'][number] & Product & { line_no: number; price: number };

async function resolveLines(tx: ClientBase, save: SaveDealLines): Promise<Line[]> {
  const ids = save.input.lines.map((line) => line.product_id);
  if (new Set(ids).size !== ids.length) throw new DealLinesError(422, 'DUPLICATE_PRODUCT');
  const { tenantId } = save.access;
  const kept = await keptProducts(tx, tenantId, save.dealId);
  const fresh = await productsOf(
    tx,
    tenantId,
    ids.filter((id) => !kept.has(id)),
  );
  const lines = save.input.lines.map((input, index) => {
    const product = kept.get(input.product_id) ?? fresh.get(input.product_id);
    if (!product) throw new DealLinesError(422, 'UNKNOWN_PRODUCT');
    if (product.price === null) throw new DealLinesError(422, 'PRODUCT_WITHOUT_PRICE');
    return { ...input, ...product, price: product.price, line_no: index + 1 };
  });
  if (new Set(lines.map((line) => line.currency)).size > 1)
    throw new DealLinesError(422, 'CURRENCY_MISMATCH');
  return lines;
}

async function persist(tx: ClientBase, save: SaveDealLines, lines: Line[]) {
  const key = [save.access.tenantId, save.dealId];
  await tx.query(
    `INSERT INTO sale.deal_line_set (tenant_id, deal_id, version, currency, net_total, updated_by)
     VALUES ($1, $2, $3, $4, 0, $5)
     ON CONFLICT (tenant_id, deal_id) DO UPDATE SET version = EXCLUDED.version,
       currency = EXCLUDED.currency, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [...key, save.version + 1, lines[0]?.currency ?? null, save.access.userId ?? null],
  );
  await tx.query('DELETE FROM sale.deal_line WHERE tenant_id = $1 AND deal_id = $2', key);
  await tx.query(
    `INSERT INTO sale.deal_line (tenant_id, deal_id, line_no, product_id, name, code, unit,
       quantity, unit_price, discount_percent)
     SELECT $1::uuid, $2::uuid, * FROM unnest($3::int[], $4::text[], $5::text[], $6::text[],
       $7::text[], $8::numeric[], $9::numeric[], $10::numeric[])`,
    [
      ...key,
      ...(['line_no', 'product_id', 'name', 'code', 'unit', 'quantity', 'price'] as const).map(
        (column) => lines.map((line) => line[column]),
      ),
      lines.map((line) => line.discount_percent),
    ],
  );
  const { rows } = await tx.query<{ net_total: number }>(
    `UPDATE sale.deal_line_set s SET net_total = coalesce(
       (SELECT sum(${NET}) FROM sale.deal_line l
         WHERE l.tenant_id = s.tenant_id AND l.deal_id = s.deal_id), 0)
      WHERE tenant_id = $1 AND deal_id = $2 RETURNING net_total::float8 AS net_total`,
    key,
  );
  return rows[0]?.net_total ?? 0;
}

async function record(tx: ClientBase, save: SaveDealLines, facts: { items: number; net: number }) {
  const { tenantId, userId } = save.access;
  const version = save.version + 1;
  await writeAudit(tx, {
    tenant_id: tenantId,
    actor_type: 'user',
    actor_id: userId ?? '',
    action: 'sales.deal_lines.edit',
    entity_type: 'deal',
    entity_id: save.dealId,
    changes: { items: facts.items, version },
    outcome: 'success',
    correlation_id: save.correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: tenantId,
      event_type: DEAL_LINES_EVENT,
      schema_version: 1,
      aggregate_type: 'sale_deal_lines',
      aggregate_id: save.dealId,
      aggregate_version: version,
      correlation_id: save.correlationId,
      actor: { type: 'user', id: userId ?? '' },
      payload: { deal_id: save.dealId, version, lines: facts.items, net_total: facts.net },
    }),
  );
}

/** Replaces the deal's lines when `version` is the current one (0 = none yet); the new version. */
export async function saveDealLines(tx: ClientBase, save: SaveDealLines) {
  const lockKey = `deal-lines:${save.access.tenantId}:${save.dealId}`;
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockKey]);
  const { rows } = await tx.query<{ version: number }>(
    'SELECT version FROM sale.deal_line_set WHERE tenant_id = $1 AND deal_id = $2',
    [save.access.tenantId, save.dealId],
  );
  if ((rows[0]?.version ?? 0) !== save.version) throw new DealLinesError(412, 'VERSION_CONFLICT');
  const lines = await resolveLines(tx, save);
  const net = await persist(tx, save, lines);
  await record(tx, save, { items: lines.length, net });
  return save.version + 1;
}
