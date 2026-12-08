// The audience of a segment (T-322, ADR-008 §2): its rules over the CRM contacts the caller may see
// (`crm.contact.view`), then the broadcasts module's audience statement (consent, address,
// frequency cap). The preview counts that result; a broadcast draft freezes the same in-scope
// contacts and its fan-out runs the same statement on them, so both agree.
import {
  applyFieldPolicy,
  scopeFilter,
  type Access,
  type ScopeColumns,
  type SqlFragment,
} from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import type { Queryable } from '@lavin/events';
import { readBroadcastCap } from '@lavin/settings';
import {
  audienceQuery,
  MAX_BROADCAST_CONTACTS,
  type SegmentSource,
  type Suppression,
} from '../broadcasts/index.ts';
import { compileRules, type SegmentChannel, type SegmentDefinition } from './segment-rules.ts';
import { findVersion } from './segments.ts';

const SAMPLE_SIZE = 10;
/** Phone and email in a sample are bulk contact details, so they need the export grant. */
const CONTACT_EXPORT = 'crm.contact.export';

/** A contact's business unit is its team's (`sale.crm_record` has no unit column). */
const CONTACT_COLUMNS: ScopeColumns = {
  tenant: 'r.tenant_id',
  businessUnit: 'ct.business_unit_id',
  team: 'r.team_id',
  owner: 'r.owner_user_id',
};

/** The live contacts matching the rules in the caller's scope; `$1` must be the tenant id. */
function segmentCandidates(access: Access, definition: SegmentDefinition) {
  return (first: number): SqlFragment => {
    const scope = scopeFilter(access, 'crm.contact.view', {
      columns: CONTACT_COLUMNS,
      firstParameter: first,
    });
    const rules = compileRules(definition, first + scope.values.length);
    return {
      text: `SELECT r.record_id AS contact_id FROM sale.crm_record r
               LEFT JOIN orgs.team ct ON ct.id = r.team_id
              WHERE r.tenant_id = $1 AND r.entity = 'contact' AND NOT r.deleted
                AND ${scope.text} AND ${rules.text}`,
      values: [...scope.values, ...rules.values],
    };
  };
}

interface Counts extends Record<Suppression, number> {
  matched: number;
  allowed: number;
  sample: string[];
}

interface SampleContact extends Record<string, unknown> {
  id: string;
  crm_ref: string;
}

/** Sample contacts: id, CRM ref and name; phone/email only where the caller may export them. */
async function sampleOf(db: Queryable, access: Access, ids: string[]): Promise<SampleContact[]> {
  if (ids.length === 0) return [];
  const exportable = scopeFilter(access, CONTACT_EXPORT, {
    columns: CONTACT_COLUMNS,
    firstParameter: 3,
  });
  const { rows } = await db.query<{
    crm_ref: string;
    name: string | null;
    phone: string | null;
    email: string | null;
    exportable: boolean;
  }>(
    `SELECT r.record_id AS crm_ref, r.fields->>'title' AS name, r.fields->>'phone' AS phone,
            r.fields->>'email' AS email, ${exportable.text} AS exportable
       FROM sale.crm_record r LEFT JOIN orgs.team ct ON ct.id = r.team_id
      WHERE r.tenant_id = $1 AND r.entity = 'contact' AND r.record_id = ANY($2)
      ORDER BY r.record_id`,
    [access.tenantId, ids, ...exportable.values],
  );
  return rows.map((row) => {
    const contact: Record<string, unknown> = {
      id: recordAggregateId(access.tenantId, 'contact', row.crm_ref),
      crm_ref: row.crm_ref,
    };
    if (row.name) contact['name'] = row.name;
    if (row.exportable && row.phone) contact['phone'] = row.phone;
    if (row.exportable && row.email) contact['email'] = row.email;
    return applyFieldPolicy(access, 'crm.contact', contact) as SampleContact;
  });
}

/** How many contacts match, how many may be messaged on the channel now, and a sample of those. */
export async function previewAudience(
  db: Queryable,
  access: Access,
  input: { channel: SegmentChannel; definition: SegmentDefinition },
) {
  const audience = audienceQuery({
    tenantId: access.tenantId,
    channel: input.channel,
    cap: await readBroadcastCap(db, access.tenantId),
    candidates: segmentCandidates(access, input.definition),
  });
  const { rows } = await db.query<Counts>(
    `SELECT count(*)::int AS matched,
            count(*) FILTER (WHERE a.reason IS NULL)::int AS allowed,
            count(*) FILTER (WHERE a.reason = 'no_consent')::int AS no_consent,
            count(*) FILTER (WHERE a.reason = 'opted_out')::int AS opted_out,
            count(*) FILTER (WHERE a.reason = 'no_address')::int AS no_address,
            count(*) FILTER (WHERE a.reason = 'frequency_cap')::int AS frequency_cap,
            coalesce((array_agg(a.contact_id ORDER BY a.contact_id)
                      FILTER (WHERE a.reason IS NULL))[1:${SAMPLE_SIZE}], '{}') AS sample
       FROM (${audience.text}) a`,
    audience.values,
  );
  const counts = rows[0];
  if (!counts) throw new Error('audience preview returned no row');
  const { matched, allowed, no_consent, opted_out, no_address, frequency_cap } = counts;
  return {
    matched,
    allowed,
    suppressed: { no_consent, opted_out, no_address, frequency_cap },
    sample: await sampleOf(db, access, counts.sample),
  };
}

/** For a broadcast draft (the broadcasts module's `SegmentSource`): the version's channel and
 * the contacts its rules match in the caller's scope, one more than a broadcast may hold at most. */
export const segmentContacts: SegmentSource = async (db, access, versionId) => {
  const version = await findVersion(db, access, { versionId });
  if (!version) return undefined;
  const candidates = segmentCandidates(access, version.definition)(2);
  const { rows } = await db.query<{ contact_id: string }>(
    `SELECT c.contact_id FROM (${candidates.text}) c
      ORDER BY c.contact_id LIMIT ${MAX_BROADCAST_CONTACTS + 1}`,
    [access.tenantId, ...candidates.values],
  );
  return { channel: version.channel, contactIds: rows.map((row) => row.contact_id) };
};
