// Writes to an admin-defined ERP (T-553, SALE-011; owner 2026-12-16), only after an approval: a
// customer (person) when the deal's contact has no ERP id yet, then a proforma whose `{lines}` are
// the deal's lines rendered from the `line` template. Same session, origin and guarded call as the
// reads; each call reports to `onCall` once; a failure throws `ErpCallError` with the step and a
// short code (never a URL, body or secret), and the caller never repeats it on its own.
import { checkedAnswer, templateCall, textAt, type Lists, type Values } from '@lavin/http';
import type { ErpHttpDefinition, ErpWriteDefinition } from '@lavin/settings';
import {
  callOptions,
  ErpCallError,
  logged,
  parserOf,
  sessionFor,
  withHeader,
  type ErpCall,
  type ErpCallOptions,
  type Session,
} from './session.ts';

const MAX_ID = 200;

type WriteStep = ErpWriteDefinition['proforma'] | NonNullable<ErpWriteDefinition['customer']>;

export interface ErpCreated {
  id: string;
  /** What people see (a proforma number), when the definition reads one. */
  number: string | null;
}

export interface ErpCustomerValues {
  name: string;
  phone: string;
  email: string;
  reference: string;
}

export interface ErpProformaValues {
  customer_id: string;
  reference: string;
  title: string;
  currency: string;
  net_total: string;
  vat: string;
  gross_total: string;
  date: string;
}

async function create(
  call: { step: ErpCall['step']; write: WriteStep; values: Values; lists?: Lists },
  session: Session,
  options: ErpCallOptions,
): Promise<ErpCreated> {
  const [created] = await logged(options, { step: call.step, page: 1 }, async () => {
    const request = withHeader(call.write.request, session.header);
    const values = { ...session.values, ...call.values };
    const input = { request, values, lists: call.lists };
    const answer = await templateCall(call.step, input, callOptions(options));
    const parsed = checkedAnswer(call.step, { request, answer }, parserOf(call.write.answer));
    const id = textAt(parsed, call.write.id)?.trim();
    if (!id) throw new ErpCallError(`${call.step} failed: no id`);
    const number = call.write.number ? textAt(parsed, call.write.number)?.trim() : null;
    return [{ id: id.slice(0, MAX_ID), number: number ? number.slice(0, MAX_ID) : null }];
  });
  if (!created) throw new ErpCallError(`${call.step} failed: no id`);
  return created;
}

/** The writes of the definition, or a refusal when it defines none. */
function writesOf(definition: ErpHttpDefinition): ErpWriteDefinition {
  if (!definition.write) throw new ErpCallError('write_proforma failed: not defined');
  return definition.write;
}

/** Logs in once (when the definition says so) for the writes that follow. */
export function openErpSession(definition: ErpHttpDefinition, options: ErpCallOptions) {
  writesOf(definition);
  return sessionFor(definition, options);
}

export function createErpCustomer(
  input: { definition: ErpHttpDefinition; session: Session; values: ErpCustomerValues },
  options: ErpCallOptions,
): Promise<ErpCreated> {
  const write = writesOf(input.definition).customer;
  if (!write) throw new ErpCallError('write_customer failed: not defined');
  const values = { ...input.values };
  return create({ step: 'write_customer', write, values }, input.session, options);
}

export function createErpProforma(
  input: {
    definition: ErpHttpDefinition;
    session: Session;
    values: ErpProformaValues;
    lines: Values[];
  },
  options: ErpCallOptions,
): Promise<ErpCreated> {
  const write = writesOf(input.definition).proforma;
  const lists = { lines: { template: write.line, items: input.lines } };
  const values = { ...input.values };
  return create({ step: 'write_proforma', write, values, lists }, input.session, options);
}
