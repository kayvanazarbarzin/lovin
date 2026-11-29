import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const DOCUMENT_LINK_SECRET = 'sale.document_link_key';
export const LINK_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

export interface DocumentGrant {
  id: string;
  tenant_id: string;
  document_id: string;
  version: number;
  expires_at: Date;
}

const tokenParts = z.tuple([z.uuid(), z.string().regex(/^[A-Za-z0-9_-]{43}$/)]);

export function parseDocumentLink(token: string) {
  const parsed = tokenParts.safeParse(token.split('.'));
  if (!parsed.success) return null;
  const [id, signature] = parsed.data;
  return { id, signature };
}

function signature(key: string, grant: DocumentGrant) {
  return createHmac('sha256', key)
    .update(
      JSON.stringify([
        'sale.document.v1',
        grant.tenant_id,
        grant.document_id,
        grant.version,
        grant.id,
        grant.expires_at.toISOString(),
      ]),
    )
    .digest('base64url');
}

export function signDocumentLink(key: string, grant: DocumentGrant) {
  return grant.id + '.' + signature(key, grant);
}

export function authenticDocumentLink(key: string, grant: DocumentGrant, supplied: string) {
  const actual = Buffer.from(supplied);
  const expected = Buffer.from(signature(key, grant));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
