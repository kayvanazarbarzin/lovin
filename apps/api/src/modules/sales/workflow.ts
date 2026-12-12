import { recordIdOf } from '@lavin/crm-adapter';
import type { EventHandler } from '@lavin/events';
import { formatJalali, t } from '@lavin/i18n';
import type { FlowableClient } from '@lavin/workflow-facade';
import type { ClientBase } from 'pg';
import { recordGroups } from '../crm/index.ts';
import {
  DOCUMENT_CHANGED,
  FIELDS,
  identity,
  MATCH,
  recordState,
  type Actor,
  type Snapshot,
} from './versions.ts';

type Render = (page: { title: string; date: string; paragraphs: string[] }) => Promise<Buffer>;
type Work = { tx: ClientBase; row: Snapshot; actor: Actor; engine: FlowableClient };
async function advance(work: Work, state: string) {
  await work.tx.query(`UPDATE sale.document_version SET state=$4 WHERE ${MATCH}`, [
    ...identity(work.row),
    state,
  ]);
  await recordState(work.tx, work.row, state, work.actor);
}

/** The current groups of the deal's account: the discount decision's `customerGroups` (T-538). */
async function customerGroups(tx: ClientBase, row: Snapshot) {
  const recordId = row.deal_id && recordIdOf(row.tenant_id, 'deal', row.deal_id);
  return recordId ? recordGroups(tx, row.tenant_id, { entity: 'deal', recordId }) : [];
}

async function prepare(work: Work, render: Render) {
  const { row, engine, tx } = work;
  const pdf = await render({
    title: row.title,
    date: formatJalali(row.created_at),
    paragraphs: [t(`sale.template.${row.template_key}`), ...row.paragraphs],
  });
  const run = await engine.startInTenant(
    row.tenant_id,
    'BPM-QUOTE-01',
    {
      discountPercent: Number(row.discount_percent),
      customerGroups: await customerGroups(tx, row),
    },
    row.document_id + ':' + row.version,
  );
  const [task] = await engine.tasks(run.id);
  if (task?.taskDefinitionKey === 'draft') await engine.complete(task.id);
  const [next] = await engine.tasks(run.id);
  const { value } = await engine.processVariable(run.id, 'approver');
  let state = 'review';
  if (next?.taskDefinitionKey === 'dispatch' && value === 'none') state = 'ready';
  else if (next?.taskDefinitionKey !== 'manager_approval' || value !== 'sales_manager') {
    state = 'unconfigured';
  }
  await tx.query(`UPDATE sale.document_version SET process_id=$4,pdf=$5 WHERE ${MATCH}`, [
    ...identity(row),
    run.id,
    pdf,
  ]);
  await advance(work, state);
}

async function finishReview(work: Work, id: string) {
  const approved = work.row.state === 'approving';
  const [task] = await work.engine.tasks(id);
  if (task?.taskDefinitionKey === 'manager_approval')
    await work.engine.complete(task.id, { approved });
  if (approved && (await work.engine.tasks(id))[0]?.taskDefinitionKey === 'dispatch')
    return advance(work, 'ready');
  if (!approved && (await work.engine.endEvents(id)).includes('rejected'))
    return advance(work, 'rejected');
  throw new Error('Quote process has not reached the expected approval outcome');
}

async function deliver(work: Work, id: string) {
  const { engine, row } = work;
  const [task] = await engine.tasks(id);
  if (task?.taskDefinitionKey === 'dispatch') await engine.complete(task.id);
  if (row.state !== 'accepted') return;
  const [answer] = await engine.tasks(id);
  if (answer?.taskDefinitionKey === 'customer_answer')
    await engine.complete(answer.id, { accepted: true });
  if (!(await engine.endEvents(id)).includes('accepted'))
    throw new Error('Customer answer not recorded by BPM');
}

export function documentConsumer(tenantId: string, engine: FlowableClient, render: Render) {
  const handler: EventHandler = async (event, tx) => {
    if (event.tenant_id !== tenantId) return;
    const {
      rows: [row],
    } = await tx.query<Snapshot>(
      `SELECT ${FIELDS} FROM sale.document_version WHERE ${MATCH} FOR UPDATE`,
      [tenantId, event.aggregate_id, event.aggregate_version],
    );
    if (!row || row.state !== event.payload['state']) return;
    const work: Work = {
      tx,
      row,
      engine,
      actor: { type: 'service', id: 'sales-document-worker', correlationId: event.correlation_id },
    };
    if (row.state === 'draft') return prepare(work, render);
    if (!row.process_id) return;
    if (['approving', 'rejecting'].includes(row.state)) return finishReview(work, row.process_id);
    if (['sent', 'viewed', 'accepted'].includes(row.state)) return deliver(work, row.process_id);
    if (row.state === 'superseded' && (await engine.tasks(row.process_id)).length)
      await engine.cancel(row.process_id, 'document_superseded');
  };
  return { consumer: 'sales-document-workflow', eventTypes: [DOCUMENT_CHANGED], handler };
}
