// Knowledge documents as the UI uses them (T-304 API) and the pure rules of the knowledge page:
// the media type sent with a file, the upload query, and whether the list still changes.

export const CLASSIFICATIONS = ['public', 'internal', 'confidential', 'restricted'] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];
export type KnowledgeStatus =
  'pending' | 'indexed' | 'failed' | 'archived' | 'pending_eval' | 'eval_failed';
/** The page offers the whole organization or the uploader's own teams (/me has team ids). */
export type AclChoice = 'tenant' | 'team';

export interface KnowledgeDocument {
  id: string;
  title: string;
  version: number;
  status: KnowledgeStatus;
  classification: Classification;
  acl_scope_type: string;
  acl_scope_ids: string[];
  file_type: string | null;
  failure_reason: string | null;
  chunk_count: number;
  created_at: string;
  updated_at: string;
}

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  md: 'text/markdown',
  markdown: 'text/markdown',
  html: 'text/html',
  htm: 'text/html',
  csv: 'text/csv',
};
export const ACCEPTED_FILES = Object.keys(MEDIA_TYPES)
  .map((extension) => `.${extension}`)
  .join(',');

/** The API's media type for a file name (browsers leave Markdown untyped); null when refused. */
export function mediaTypeOf(fileName: string): string | null {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return null;
  return MEDIA_TYPES[fileName.slice(dot + 1).toLowerCase()] ?? null;
}

export interface UploadInput {
  title: string;
  classification: Classification;
  acl: AclChoice;
  teamIds: string[];
}

export function uploadQuery(input: UploadInput): string {
  const query = new URLSearchParams({
    title: input.title.trim(),
    classification: input.classification,
    acl_type: input.acl,
  });
  if (input.acl === 'team') query.set('acl_ids', input.teamIds.join(','));
  return query.toString();
}

/** The list is refreshed while a document is still being indexed. */
export const hasPending = (documents: KnowledgeDocument[]) =>
  documents.some((document) => document.status === 'pending');
