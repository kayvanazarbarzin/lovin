// scopeFilter: the principal's grants for one permission as a parameterized SQL WHERE fragment
// (ADR-003 §Authorization 5). Always tenant-bound; a restriction whose column the table does not
// have makes that grant match nothing (fail closed).
import { grantsOf, type Access, type Grant, type Restriction } from './access.ts';

/** Column names (optionally `alias.column`) of the queried table. */
export interface ScopeColumns {
  tenant: string;
  businessUnit?: string;
  team?: string;
  assignee?: string;
  owner?: string;
}

export interface ScopeFilterOptions {
  columns: ScopeColumns;
  /** Number of the first placeholder, when the query already uses `$1…$n` (default 1). */
  firstParameter?: number;
}

export interface SqlFragment {
  text: string;
  values: unknown[];
}

const IDENTIFIER = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/;

const COLUMN_OF: Record<Restriction['scope'], keyof ScopeColumns> = {
  business_unit: 'businessUnit',
  team: 'team',
  assigned: 'assignee',
  own: 'owner',
};

export function scopeFilter(
  access: Access,
  permission: string,
  options: ScopeFilterOptions,
): SqlFragment {
  const { columns } = options;
  for (const column of Object.values(columns)) {
    if (!IDENTIFIER.test(column)) throw new Error(`scopeFilter: invalid column name ${column}`);
  }
  const grants = grantsOf(access, permission) ?? [];
  if (grants.length === 0) return { text: 'FALSE', values: [] };
  const values: unknown[] = [];
  const parameter = (value: unknown) => {
    values.push(value);
    return `$${(options.firstParameter ?? 1) + values.length - 1}`;
  };
  const tenant = `${columns.tenant} = ${parameter(access.tenantId)}`;
  if (grants.some((grant) => grant.length === 0)) return { text: `(${tenant})`, values };
  const clauses = grants.map((grant) => grantSql(grant, access, columns, parameter));
  return { text: `(${tenant} AND (${clauses.join(' OR ')}))`, values };
}

function grantSql(
  grant: Grant,
  access: Access,
  columns: ScopeColumns,
  parameter: (value: unknown) => string,
): string {
  // Check every column first so a FALSE grant adds no unused parameters.
  const usable = grant.every(
    (restriction) =>
      columns[COLUMN_OF[restriction.scope]] !== undefined &&
      ('ids' in restriction || access.userId !== null),
  );
  if (!usable) return 'FALSE';
  const parts = grant.map((restriction) => {
    const column = columns[COLUMN_OF[restriction.scope]];
    return 'ids' in restriction
      ? `${column} = ANY(${parameter(restriction.ids)})`
      : `${column} = ${parameter(access.userId)}`;
  });
  return `(${parts.join(' AND ')})`;
}
