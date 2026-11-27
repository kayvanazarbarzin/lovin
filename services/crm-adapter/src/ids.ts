// Lavin ids for Corteza records. Corteza ids are uint64 numbers; Lavin APIs and events use UUIDs.
// The UUID (RFC 9562 version 8) carries a hash of tenant and entity in its first 60 bits and the
// Corteza id in its last 62 bits, so it converts both ways without a lookup table, and an id of
// another tenant or entity does not decode.
import { createHash } from 'node:crypto';

const LOW_BITS = (1n << 62n) - 1n;
const VARIANT = 2n << 62n;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const prefixOf = (tenantId: string, entity: string) =>
  createHash('sha256').update(`${tenantId}:${entity}`).digest('hex').slice(0, 15);

export function recordAggregateId(tenantId: string, entity: string, recordId: string): string {
  if (!/^\d{1,19}$/.test(recordId) || BigInt(recordId) > LOW_BITS)
    throw new Error('Corteza record id out of range');
  const prefix = prefixOf(tenantId, entity);
  const low = (BigInt(recordId) | VARIANT).toString(16);
  return `${prefix.slice(0, 8)}-${prefix.slice(8, 12)}-8${prefix.slice(12, 15)}-${low.slice(0, 4)}-${low.slice(4)}`;
}

/** The Corteza record id inside a Lavin id, or null when the id is not one of this tenant/entity. */
export function recordIdOf(tenantId: string, entity: string, id: string): string | null {
  const value = id.toLowerCase();
  if (!UUID.test(value)) return null;
  const hex = value.replaceAll('-', '');
  const prefix = prefixOf(tenantId, entity);
  if (hex.slice(0, 12) + hex.slice(13, 16) !== prefix || hex[12] !== '8') return null;
  if ((BigInt('0x' + hex.slice(16)) & VARIANT) !== VARIANT) return null;
  return (BigInt('0x' + hex.slice(16)) & LOW_BITS).toString(10);
}
