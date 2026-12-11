// Server-side reads of the quote and contract pages (T-542). `null` means the API refused or
// hides the item (outside the caller's scope); the page then shows "forbidden".
import type { Session } from '../../lib/auth/store.ts';
import type { DocumentVersion, SalesDocument } from './document-model.ts';
import { readJson } from './load.ts';

export async function loadDealDocuments(session: Session, dealId: string) {
  const page = await readJson<{ items: SalesDocument[] }>(session, `/deals/${dealId}/documents`);
  return page?.items ?? null;
}

export function loadDocument(session: Session, id: string) {
  return readJson<SalesDocument>(session, `/sales/documents/${id}`);
}

export async function loadVersions(session: Session, id: string) {
  const page = await readJson<{ items: DocumentVersion[] }>(
    session,
    `/sales/documents/${id}/versions`,
  );
  return page?.items ?? [];
}
