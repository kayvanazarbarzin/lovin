import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { authenticDocumentLink, parseDocumentLink, signDocumentLink } from './document-link.ts';

it('binds the link to one grant, document version, tenant and expiry', () => {
  const key = randomBytes(32).toString('hex');
  const grant = {
    id: randomUUID(),
    document_id: randomUUID(),
    tenant_id: randomUUID(),
    version: 1,
    expires_at: new Date('2026-12-05T00:00:00Z'),
  };
  const parts = parseDocumentLink(signDocumentLink(key, grant));
  if (!parts) throw new Error('Missing signature');
  expect(parts.id).toBe(grant.id);
  expect(authenticDocumentLink(key, grant, parts.signature)).toBe(true);
  for (const patch of [
    { id: randomUUID() },
    { document_id: randomUUID() },
    { tenant_id: randomUUID() },
    { version: 2 },
    { expires_at: new Date(grant.expires_at.getTime() + 1) },
  ]) {
    expect(authenticDocumentLink(key, { ...grant, ...patch }, parts.signature)).toBe(false);
  }
  expect(parseDocumentLink(grant.id + '.')).toBeNull();
});
