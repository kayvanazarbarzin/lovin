// Duplicate candidates (SALE-002): leads in the caller's scope with the same phone (E.164, or the
// national form of records stored before E.164), the same email, or the same name. Candidates
// are only reported; merging is always a separate, explicit request.
import type { Access } from '@lavin/authz';
import { recordAggregateId, type CrmRecord, type CrmRepository } from '@lavin/crm-adapter';
import { nationalIranPhone, normalizeIranPhone, normalizePersian } from '@lavin/i18n';

export interface Candidate {
  id: string;
  confidence: number;
}

interface Probe {
  filters?: Record<string, string>;
  text?: string;
  matches?: (record: CrmRecord) => boolean;
  confidence: number;
}

const value = (fields: Record<string, unknown>, name: string) =>
  typeof fields[name] === 'string' && fields[name] !== '' ? (fields[name] as string) : null;

function probesFor(record: CrmRecord): Probe[] {
  const probes: Probe[] = [];
  const phone = value(record.fields, 'phone');
  if (phone) {
    const e164 = normalizeIranPhone(phone);
    for (const form of new Set([e164, nationalIranPhone(e164)]))
      probes.push({ filters: { phone: form }, confidence: 0.95 });
  }
  const email = value(record.fields, 'email');
  if (email) probes.push({ filters: { email: email.toLowerCase() }, confidence: 0.9 });
  const name = value(record.fields, 'full_name');
  if (name) {
    const normalized = normalizePersian(name);
    const sameName = (other: CrmRecord) =>
      normalizePersian(value(other.fields, 'full_name') ?? '') === normalized;
    probes.push({ text: normalized, matches: sameName, confidence: 0.6 });
  }
  return probes;
}

export async function duplicateCandidates(
  crm: CrmRepository,
  access: Access,
  record: CrmRecord,
): Promise<Candidate[]> {
  const found = new Map<string, number>();
  for (const probe of probesFor(record)) {
    const { items } = await crm.list(access, 'lead', {
      limit: 10,
      ...(probe.filters ? { filters: probe.filters } : {}),
      ...(probe.text ? { text: probe.text, field: 'full_name' } : {}),
    });
    for (const other of items) {
      if (other.id === record.id || (probe.matches && !probe.matches(other))) continue;
      found.set(other.id, Math.max(found.get(other.id) ?? 0, probe.confidence));
    }
  }
  return [...found]
    .sort(([, a], [, b]) => b - a)
    .slice(0, 10)
    .map(([id, confidence]) => ({
      id: recordAggregateId(access.tenantId, 'lead', id),
      confidence,
    }));
}
