import { z } from 'zod';

export const KNOWLEDGE_TYPES = ['pdf', 'docx', 'md', 'html', 'csv'] as const;
export type KnowledgeType = (typeof KNOWLEDGE_TYPES)[number];
const classification = z.enum(['public', 'internal', 'confidential', 'restricted']);
const aclType = z.enum(['tenant', 'business_unit', 'team']);
const status = z.enum(['pending', 'indexed', 'failed', 'archived', 'pending_eval', 'eval_failed']);
const uuidList = z
  .string()
  .max(3_700)
  .transform((value) => value.split(',').filter(Boolean))
  .pipe(z.array(z.uuid()).max(100));

export const idParams = z.object({ id: z.uuid() });
export const uploadQuery = z.strictObject({
  title: z.string().trim().min(1).max(300),
  classification: classification.default('internal'),
  acl_type: aclType.default('tenant'),
  acl_ids: uuidList.default([]),
});
export const versionQuery = z.strictObject({ title: z.string().trim().min(1).max(300).optional() });
export const listQuery = z.strictObject({ status: status.optional() });
export const knowledgeDocument = z.object({
  id: z.uuid(),
  title: z.string(),
  version: z.int().positive(),
  status,
  classification,
  acl_scope_type: z.string(),
  acl_scope_ids: z.array(z.uuid()),
  file_type: z.enum(KNOWLEDGE_TYPES).nullable(),
  failure_reason: z.string().nullable(),
  chunk_count: z.int().nonnegative(),
  created_at: z.date(),
  updated_at: z.date(),
});

export const searchQuery = z.strictObject({
  q: z.string().trim().min(1).max(1_000),
  k: z.coerce.number().int().min(1).max(20).default(5),
});
export const searchHit = z.object({
  chunk_id: z.uuid(),
  document_id: z.uuid(),
  doc_version: z.int().positive(),
  title: z.string(),
  chunk_index: z.int().nonnegative(),
  content: z.string(),
  score: z.number(),
});

export type UploadQuery = z.infer<typeof uploadQuery>;
export type KnowledgeDocument = z.infer<typeof knowledgeDocument>;
export type AclType = z.infer<typeof aclType>;
