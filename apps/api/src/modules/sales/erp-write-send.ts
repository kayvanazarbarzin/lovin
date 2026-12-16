// The worker's ERP writes (T-553, SALE-011): an approved request is claimed once (approved →
// sending, committed before any call) and sent through `@lavin/erp`. The customer is the one Lavin
// created for the contact before (`sale.erp_customer_link`), else a synced ERP customer with the
// same mobile number, else a new one — linked at once, so a failing proforma never creates it
// twice; then the proforma from the request's lines. Each call writes one audit row (service actor,
// one correlation id per request, no record data). The request ends `sent` or `failed` with a short
// code, and a failed one is never sent again: that needs a new request and a new approval. With a
// flag off or no write definition it fails without any call.
import { randomUUID } from 'node:crypto';
import {
  createErpCustomer,
  createErpProforma,
  ErpCallError,
  openErpSession,
  type ErpCall,
  type Session,
} from '@lavin/erp';
import { createEvent, writeOutbox } from '@lavin/events';
import { normalizeIranPhone } from '@lavin/i18n';
import { isFeatureEnabled, type ErpHttpDefinition, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import { ERP_FEATURE, storedErpDefinition } from './erp-connector.ts';
import { failureOf, shortCode } from './erp-sync.ts';
import { ERP_WRITE_FEATURE, type ErpWritePayload } from './erp-write-store.ts';

const RUN = 'erp-write';
const BATCH = 10;

export interface ErpWriteDeps {
  pool: Pool;
  kek: Kek;
  internalHosts?: readonly string[] | undefined;
  now?: () => Date;
}

interface Claimed {
  id: string;
  tenant_id: string;
  deal_id: string;
  payload: ErpWritePayload;
}

interface Sending extends Claimed {
  correlationId: string;
}

async function claim(pool: Pool): Promise<Claimed | null> {
  const { rows } = await pool.query<Claimed>(
    `UPDATE sale.erp_write SET status = 'sending'
      WHERE id = (SELECT id FROM sale.erp_write WHERE status = 'approved'
                   ORDER BY decided_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, tenant_id, deal_id, payload`,
  );
  return rows[0] ?? null;
}

const auditCall = (pool: Pool, write: Sending) => async (call: ErpCall) => {
  await writeAudit(pool, {
    tenant_id: write.tenant_id,
    actor_type: 'service',
    actor_id: RUN,
    action: 'sales.erp.call',
    entity_type: 'sales.erp_write',
    entity_id: write.id,
    changes: { step: call.step, page: call.page, items: call.items, failure: failureOf(call) },
    outcome: call.ok ? 'success' : 'error',
    correlation_id: write.correlationId,
  });
};

/** The ERP customer of the contact: created by Lavin before, or synced with the same mobile. */
async function knownCustomer(pool: Pool, write: Sending): Promise<string | null> {
  const { contact } = write.payload;
  const linked = await pool.query<{ external_id: string }>(
    'SELECT external_id FROM sale.erp_customer_link WHERE tenant_id = $1 AND contact_id = $2',
    [write.tenant_id, contact.id],
  );
  if (linked.rows[0]) return linked.rows[0].external_id;
  const digits = normalizeIranPhone(contact.phone).replace(/\D/g, '');
  if (digits.length < 10) return null;
  const synced = await pool.query<{ external_id: string }>(
    `SELECT external_id FROM sale.erp_record
      WHERE tenant_id = $1 AND entity = 'customer' AND NOT deleted
        AND right(regexp_replace(translate(fields->>'phone', '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩',
              '01234567890123456789'), '\\D', '', 'g'), 10) = $2
      ORDER BY external_id LIMIT 1`,
    [write.tenant_id, digits.slice(-10)],
  );
  return synced.rows[0]?.external_id ?? null;
}

type Context = { definition: ErpHttpDefinition; session: Session; options: SendOptions };
type SendOptions = Parameters<typeof openErpSession>[1];

async function newCustomer(deps: ErpWriteDeps, write: Sending, context: Context) {
  const { contact } = write.payload;
  const values = {
    name: contact.name,
    phone: contact.phone,
    email: contact.email,
    reference: write.id,
  };
  const created = await createErpCustomer({ ...context, values }, context.options);
  await transaction(deps.pool, async (tx) => {
    await tx.query(
      `INSERT INTO sale.erp_customer_link (tenant_id, contact_id, external_id, write_id)
       VALUES ($1, $2, $3, $4) ON CONFLICT (tenant_id, contact_id) DO NOTHING`,
      [write.tenant_id, contact.id, created.id, write.id],
    );
    await tx.query(
      'UPDATE sale.erp_write SET erp_customer_id = $2, customer_created = true WHERE id = $1',
      [write.id, created.id],
    );
  });
  return created.id;
}

const amount = (value: number) => String(value);

function lineValues(payload: ErpWritePayload) {
  return payload.lines.map((line) => ({
    line_no: String(line.line_no),
    product_id: line.product_id,
    product_code: line.code ?? '',
    quantity: amount(line.quantity),
    unit: line.unit ?? '',
    unit_price: amount(line.unit_price),
    discount_percent: amount(line.discount_percent),
    net: amount(line.net),
  }));
}

async function send(deps: ErpWriteDeps, write: Sending, definition: ErpHttpDefinition) {
  const options = { internalHosts: deps.internalHosts, onCall: auditCall(deps.pool, write) };
  const session = await openErpSession(definition, options);
  const context = { definition, session, options };
  const known = await knownCustomer(deps.pool, write);
  const customerId = known ?? (await newCustomer(deps, write, context));
  const { payload } = write;
  const values = {
    customer_id: customerId,
    reference: write.id,
    title: payload.title,
    currency: payload.currency ?? '',
    net_total: amount(payload.net_total),
    vat: amount(payload.vat),
    gross_total: amount(payload.gross_total),
    date: (deps.now?.() ?? new Date()).toISOString().slice(0, 10),
  };
  const proforma = await createErpProforma(
    { ...context, values, lines: lineValues(payload) },
    options,
  );
  return { customerId, proforma };
}

type Result =
  | { ok: true; customerId: string; proformaId: string; number: string | null }
  | { ok: false; failure: string };

/** `proforma_http_500`, `customer_no_id`, `login_unreachable` …, or a setup code. */
function failureCode(error: unknown): string {
  if (!(error instanceof ErpCallError)) return 'failed';
  const step = (error.message.split(' failed')[0] ?? '').replace(/^write_/, '');
  return `${step}_${shortCode(error.message)}`.slice(0, 40);
}

async function attempt(deps: ErpWriteDeps, write: Sending): Promise<Result> {
  const tenantId = write.tenant_id;
  for (const flag of [ERP_FEATURE, ERP_WRITE_FEATURE])
    if (!(await isFeatureEnabled(deps.pool, tenantId, flag)))
      return { ok: false, failure: 'feature_off' };
  const definition = await storedErpDefinition(deps.pool, deps.kek, tenantId);
  if (!definition?.write) return { ok: false, failure: 'write_not_defined' };
  try {
    const sent = await send(deps, write, definition);
    const { proforma } = sent;
    return {
      ok: true,
      customerId: sent.customerId,
      proformaId: proforma.id,
      number: proforma.number,
    };
  } catch (error) {
    return { ok: false, failure: failureCode(error) };
  }
}

async function finish(pool: Pool, write: Sending, result: Result) {
  const status = result.ok ? 'sent' : 'failed';
  await transaction(pool, async (tx) => {
    await tx.query(
      `UPDATE sale.erp_write SET status = $2, sent_at = CASE WHEN $2 = 'sent' THEN now() END,
         erp_customer_id = coalesce($3, erp_customer_id), erp_proforma_id = $4,
         erp_proforma_number = $5, failure = $6
       WHERE id = $1`,
      result.ok
        ? [write.id, status, result.customerId, result.proformaId, result.number, null]
        : [write.id, status, null, null, null, result.failure],
    );
    const changes = { deal_id: write.deal_id, status, failure: result.ok ? null : result.failure };
    await writeAudit(tx, {
      tenant_id: write.tenant_id,
      actor_type: 'service',
      actor_id: RUN,
      action: 'sales.erp_write.send',
      entity_type: 'sales.erp_write',
      entity_id: write.id,
      changes,
      outcome: result.ok ? 'success' : 'error',
      correlation_id: write.correlationId,
    });
    await writeOutbox(
      tx,
      createEvent({
        tenant_id: write.tenant_id,
        event_type: `sale.erp_write.${status}.v1`,
        schema_version: 1,
        aggregate_type: 'erp_write',
        aggregate_id: write.id,
        aggregate_version: 1,
        correlation_id: write.correlationId,
        actor: { type: 'service', id: RUN },
        payload: { id: write.id, ...changes },
      }),
    );
  });
}

/** Sends the approved requests (at most a batch per pass); returns how many were tried. */
export async function sendErpWrites(deps: ErpWriteDeps): Promise<number> {
  let tried = 0;
  while (tried < BATCH) {
    const claimed = await claim(deps.pool);
    if (!claimed) break;
    const write = { ...claimed, correlationId: randomUUID() };
    await finish(deps.pool, write, await attempt(deps, write));
    tried += 1;
  }
  return tried;
}
