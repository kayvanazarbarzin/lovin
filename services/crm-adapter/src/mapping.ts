// Corteza values ⇄ Lavin CRM records. Field lists come from the live module definition, so a field
// an admin adds in Corteza appears in the output without a code change (ADR-001 gate 2). Every
// module carries the ownership fields Lavin's RBAC needs (ADR-001 §3).
import type { CortezaField, CortezaModule, CortezaRecord } from './corteza.ts';

export const OWNERSHIP_FIELDS = ['tenant_id', 'team_id', 'bu_id', 'owner_user_id'] as const;

export interface CrmRecord {
  id: string;
  revision: number;
  tenantId: string;
  teamId: string | null;
  businessUnitId: string | null;
  ownerUserId: string | null;
  /** Business fields, typed by the Corteza field kind; ownership fields are top-level. */
  fields: Record<string, unknown>;
  createdAt: string;
  updatedAt: string | null;
  deletedAt: string | null;
}

function typed(field: CortezaField | undefined, raw: string): unknown {
  switch (field?.kind) {
    case 'Number':
      return Number(raw);
    case 'Bool':
      return raw === '1' || raw === 'true';
    default:
      return raw;
  }
}

export function fromCorteza(module: CortezaModule, record: CortezaRecord): CrmRecord {
  const byName = new Map(module.fields.map((field) => [field.name, field]));
  const values = new Map<string, string[]>();
  for (const { name, value } of record.values)
    values.set(name, [...(values.get(name) ?? []), value]);
  const fields: Record<string, unknown> = {};
  for (const field of module.fields) {
    if ((OWNERSHIP_FIELDS as readonly string[]).includes(field.name)) continue;
    const raw = values.get(field.name) ?? [];
    fields[field.name] = field.isMulti
      ? raw.map((value) => typed(field, value))
      : raw[0] === undefined
        ? null
        : typed(byName.get(field.name), raw[0]);
  }
  const first = (name: string) => values.get(name)?.[0] ?? null;
  return {
    id: record.recordID,
    revision: record.revision,
    tenantId: first('tenant_id') ?? '',
    teamId: first('team_id'),
    businessUnitId: first('bu_id'),
    ownerUserId: first('owner_user_id'),
    fields,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt ?? null,
    deletedAt: record.deletedAt ?? null,
  };
}

/** Business fields → Corteza values; unknown names are refused (no silent data loss). */
export function toCorteza(module: CortezaModule, fields: Record<string, unknown>) {
  const known = new Set(module.fields.map((field) => field.name));
  const values: CortezaRecord['values'] = [];
  for (const [name, value] of Object.entries(fields)) {
    if (!known.has(name) || (OWNERSHIP_FIELDS as readonly string[]).includes(name)) {
      throw new Error(`unknown or reserved field: ${name}`);
    }
    if (value === null || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      values.push({ name, value: typeof item === 'boolean' ? (item ? '1' : '0') : String(item) });
    }
  }
  return values;
}
