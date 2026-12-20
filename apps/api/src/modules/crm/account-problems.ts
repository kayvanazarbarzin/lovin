// Accounts whose stored values break today's account rules (T-583): a customer type or tier that is
// not a key of the tenant's lists, and for an address in Iran (or with no country) a province
// outside the 31 codes or a postal code that is not ten digits. Such values come from before the
// rules (T-536), from a list key removed later, or from a change refused with 422 that was still
// written before T-581. Read from the account projection inside the caller's `crm.account.view`
// scope; nothing is changed. A problem of a field the caller's field policy hides or masks is left
// out, so the list says nothing about a value the caller cannot see.
import { applyFieldPolicy, scopeFilter, type Access } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import { IRAN_PROVINCES } from '@lavin/i18n';
import { crmLists, CUSTOMER_TIERS_KEY, CUSTOMER_TYPES_KEY } from '@lavin/settings';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendProblem } from '../../problem.ts';
import { cursor } from './group-accounts.ts';
import type { CrmOptions } from './options.ts';

/** Problem codes, as the 422 of an account change names them. */
export const ACCOUNT_PROBLEMS = {
  UNKNOWN_CUSTOMER_TYPE: 'customer_type',
  UNKNOWN_TIER: 'tier',
  INVALID_PROVINCE: 'province',
  INVALID_POSTAL_CODE: 'postal_code',
} as const;
type ProblemCode = keyof typeof ACCOUNT_PROBLEMS;

const field = (name: string) => `nullif(r.fields->>'${name}', '')`;
const IN_IRAN = `upper(coalesce(${field('country')}, 'IR')) = 'IR'`;
// As the 422 check: Persian and Arabic digits count, spaces and dashes do not.
const POSTAL = `regexp_replace(translate(${field('postal_code')}, '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789'), '[[:space:]-]', '', 'g')`;
const PROBLEMS = `array_remove(ARRAY[
  CASE WHEN ${field('customer_type')} <> ALL($2::text[]) THEN 'UNKNOWN_CUSTOMER_TYPE' END,
  CASE WHEN ${field('tier')} <> ALL($3::text[]) THEN 'UNKNOWN_TIER' END,
  CASE WHEN ${IN_IRAN} AND ${field('province')} <> ALL($4::text[]) THEN 'INVALID_PROVINCE' END,
  CASE WHEN ${IN_IRAN} AND ${POSTAL} !~ '^[0-9]{10}$' THEN 'INVALID_POSTAL_CODE' END
], NULL)`;
const NAME = "coalesce(r.fields->>'title', '')";
const SCOPE_COLUMNS = {
  tenant: 'r.tenant_id',
  team: 'r.team_id',
  businessUnit: 't.business_unit_id',
  assignee: 'r.owner_user_id',
  owner: 'r.owner_user_id',
};

interface ProblemQuery {
  after: string[] | null;
  limit: number;
}

async function problemRows(pool: Pool, access: Access, query: ProblemQuery) {
  const lists = await crmLists(pool, access.tenantId);
  const keys = (key: typeof CUSTOMER_TYPES_KEY | typeof CUSTOMER_TIERS_KEY) =>
    lists[key].map((item) => item.key);
  const values: unknown[] = [
    access.tenantId,
    keys(CUSTOMER_TYPES_KEY),
    keys(CUSTOMER_TIERS_KEY),
    [...IRAN_PROVINCES],
  ];
  if (query.after) values.push(...query.after);
  const after = query.after ? `AND (${NAME}, r.record_id) > ($5, $6)` : '';
  const scope = scopeFilter(access, 'crm.account.view', {
    columns: SCOPE_COLUMNS,
    firstParameter: values.length + 1,
  });
  const { rows } = await pool.query<{ record_id: string; name: string; problems: ProblemCode[] }>(
    `SELECT r.record_id, ${NAME} AS name, p.problems
       FROM sale.crm_record r LEFT JOIN orgs.team t ON t.id = r.team_id
      CROSS JOIN LATERAL (SELECT ${PROBLEMS} AS problems) p
      WHERE r.tenant_id = $1 AND r.entity = 'account' AND NOT r.deleted
        AND cardinality(p.problems) > 0 ${after} AND ${scope.text}
      ORDER BY 2, 1 LIMIT ${query.limit + 1}`,
    [...values, ...scope.values],
  );
  return rows;
}

/** The problems whose field the caller sees in full (no hide or mask rule). */
function visibleProblems(access: Access) {
  const probe = Object.fromEntries(Object.values(ACCOUNT_PROBLEMS).map((name) => [name, 'x']));
  const shown = applyFieldPolicy(access, 'crm.account', probe);
  return new Set(
    (Object.keys(ACCOUNT_PROBLEMS) as ProblemCode[]).filter(
      (code) => shown[ACCOUNT_PROBLEMS[code]] === 'x',
    ),
  );
}

export async function accountProblemPage(pool: Pool, access: Access, query: ProblemQuery) {
  const rows = await problemRows(pool, access, query);
  const visible = visibleProblems(access);
  const page = rows.slice(0, query.limit);
  const items = page
    .map((row) => {
      const name = applyFieldPolicy(access, 'crm.account', { name: row.name })['name'];
      return {
        account_id: recordAggregateId(access.tenantId, 'account', row.record_id),
        ...(typeof name === 'string' ? { name } : {}),
        problems: row.problems.filter((code) => visible.has(code)),
      };
    })
    .filter((item) => item.problems.length > 0);
  const last = page.at(-1);
  const more = rows.length > query.limit && last;
  return { items, next_cursor: more ? cursor.encode([last.name, last.record_id]) : null };
}

const problemItem = z.object({
  account_id: z.guid(),
  name: z.string().optional(),
  problems: z.array(z.enum(Object.keys(ACCOUNT_PROBLEMS) as [ProblemCode, ...ProblemCode[]])),
});

/** GET /accounts/problems: accounts in the caller's scope whose stored values break the rules. */
export function accountProblemRoutes(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      '/accounts/problems',
      {
        config: { permission: 'crm.account.view' },
        schema: {
          tags: ['crm'],
          querystring: z.strictObject({
            cursor: z.string().max(2000).optional(),
            limit: z.coerce.number().int().min(1).max(200).default(50),
          }),
          response: {
            200: z.object({ items: z.array(problemItem), next_cursor: z.string().nullable() }),
          },
        },
      },
      async (request, reply) => {
        const after = cursor.decode(request.query.cursor, 2);
        if (request.query.cursor && !after)
          return sendProblem(request, reply, { status: 400, code: 'INVALID_CURSOR' });
        const access = request.access as Access;
        return accountProblemPage(options.pool, access, { after, limit: request.query.limit });
      },
    );
  };
}
