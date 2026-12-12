import { createHash } from 'node:crypto';
import { hasPermission, type Access } from '@lavin/authz';
import { inScope, recordAggregateId, recordIdOf, type CrmRepository } from '@lavin/crm-adapter';
import { normalizePersian } from '@lavin/i18n';
import type { Kek } from '@lavin/settings';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { AuditStore } from '../audit/index.ts';
import { FIELDS, latest, recordState, type Actor, type Snapshot } from './versions.ts';

export interface Options {
  pool: Pool;
  crm: CrmRepository;
  audit: AuditStore;
  kek: Kek;
}
export const content = z.strictObject({
  paragraphs: z
    .array(z.string().trim().min(1).max(2500).transform(normalizePersian))
    .min(1)
    .max(40),
  discount_percent: z.number().min(0).max(100),
});
export const createBody = content.extend({
  title: z.string().trim().min(1).max(200).transform(normalizePersian),
  deal_id: z.guid(),
  template_key: z.enum(['quote', 'proposal', 'contract']),
});
export class DocumentError extends Error {
  readonly status: 403 | 404 | 409 | 410 | 412 | 503;
  readonly code: string;
  constructor(status: DocumentError['status'], code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
export function missing(): never {
  throw new DocumentError(404, 'DOCUMENT_NOT_FOUND');
}
export function conflict(): never {
  throw new DocumentError(409, 'DOCUMENT_STATE_CONFLICT');
}
export type Caller = { access: Access; actor: Actor };
export function checkPermission(access: Access, permission: string) {
  if (!hasPermission(access, permission)) throw new DocumentError(403, 'AUTHZ_DENIED');
}
export async function accessible(
  options: Options,
  caller: Caller,
  row: Snapshot | undefined,
  action: string,
) {
  if (!row) return missing();
  const perm = `crm.${row.kind}.${action}`;
  checkPermission(caller.access, perm);
  const id = recordIdOf(row.tenant_id, row.kind, row.document_id);
  const record = id && (await options.crm.get(caller.access, row.kind, id));
  if (!record || !inScope(caller.access, perm, record)) return missing();
  return row;
}
type Issue = z.infer<typeof createBody>;
type NewVersion = Pick<
  Snapshot,
  'document_id' | 'kind' | 'template_key' | 'title' | 'version' | 'deal_id'
> &
  z.infer<typeof content>;
export async function insertVersion(tx: PoolClient, caller: Caller, issue: NewVersion) {
  const {
    rows: [row],
  } = await tx.query<Snapshot>(
    `INSERT INTO sale.document_version(tenant_id,document_id,version,kind,template_key,title,paragraphs,discount_percent,deal_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${FIELDS}`,
    [
      caller.access.tenantId,
      issue.document_id,
      issue.version,
      issue.kind,
      issue.template_key,
      issue.title,
      issue.paragraphs,
      issue.discount_percent,
      issue.deal_id,
    ],
  );
  if (!row) throw new Error('Missing document version');
  await recordState(tx, row, 'draft', caller.actor);
  return row;
}
async function metadata(crm: CrmRepository, caller: Caller, input: Issue, key: string) {
  const { access } = caller;
  const kind = input.template_key === 'contract' ? 'contract' : 'quote';
  checkPermission(access, `crm.${kind}.create`);
  const dealId = recordIdOf(access.tenantId, 'deal', input.deal_id);
  const deal = dealId && (await crm.get(access, 'deal', dealId));
  if (!deal) return missing();
  const issueKey = createHash('sha256')
    .update(caller.actor.id + ':' + key)
    .digest('hex');
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const [existing] = (await crm.list(access, kind, { filters: { issue_key: issueKey }, limit: 1 }))
    .items;
  if (existing && existing.fields['issue_hash'] !== hash) return conflict();
  const record =
    existing ??
    (await crm.create(
      access,
      kind,
      {
        title: input.title,
        deal_id: input.deal_id,
        contact_id: deal.fields['contact_id'] ?? '',
        template_key: input.template_key,
        issue_key: issueKey,
        issue_hash: hash,
      },
      {
        teamId: deal.teamId,
        businessUnitId: deal.businessUnitId,
        ownerUserId: deal.ownerUserId ?? caller.actor.id,
      },
    ));
  if (!record || !inScope(access, `crm.${kind}.create`, record)) return missing();
  return { kind, document_id: recordAggregateId(access.tenantId, kind, record.id) } as const;
}
export async function issueDocument(
  tx: PoolClient,
  options: Options,
  caller: Caller,
  request: { input: Issue; key: string },
) {
  const { input, key } = request;
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    caller.access.tenantId + caller.actor.id + key,
  ]);
  const meta = await metadata(options.crm, caller, input, key);
  return (
    (await latest(tx, caller.access.tenantId, meta.document_id)) ??
    insertVersion(tx, caller, { ...input, ...meta, version: 1 })
  );
}
