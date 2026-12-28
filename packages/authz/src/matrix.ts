// Seed of the RBAC templates from docs/security/permission-matrix.csv (138 permissions × 17 roles).
// Additive and idempotent: it inserts missing permissions, template roles and grants and updates
// permission metadata, but never changes or deletes a template grant, because templates are
// editable in the admin panel (docs/security/README.md rule 7).
import type { ClientBase } from 'pg';

/** CSV symbol → (effect, scope). See docs/security/README.md. */
const SYMBOLS = {
  T: ['allow', 'tenant'],
  B: ['allow', 'business_unit'],
  M: ['allow', 'team'],
  A: ['allow', 'assigned'],
  O: ['allow', 'own'],
  X: ['deny', 'tenant'],
} as const;
type MatrixSymbol = keyof typeof SYMBOLS;

/** Template role keys (CSV columns) and their Persian names (`auth.role.name_fa`). */
export const TEMPLATE_ROLES: Readonly<Record<string, string>> = {
  super_admin: 'مدیر ارشد',
  security_admin: 'مدیر امنیت',
  system_admin: 'مدیر سیستم',
  process_admin: 'مدیر فرایند',
  sales_manager: 'مدیر فروش',
  sales_agent: 'کارشناس فروش',
  marketing_manager: 'مدیر بازاریابی',
  content_creator: 'تولیدکننده محتوا',
  brand_approver: 'تأییدکننده برند',
  support_supervisor: 'سرپرست پشتیبانی',
  support_agent: 'کارشناس پشتیبانی',
  cti_operator: 'اپراتور تماس',
  call_monitor: 'ناظر تماس',
  ai_admin: 'مدیر هوش مصنوعی',
  analyst: 'تحلیلگر',
  viewer: 'مشاهده‌گر',
  customer_portal: 'پورتال مشتری',
};

const KEY = /^[a-z_]+\.[a-z_]+\.[a-z_]+$/; // same CHECK as auth.permission.key

export interface MatrixPermission {
  key: string;
  module: string;
  sensitive: boolean;
  /** role key → symbol, non-empty cells only */
  cells: Record<string, MatrixSymbol>;
}

export interface Matrix {
  roles: string[];
  permissions: MatrixPermission[];
}

export interface SeedResult {
  permissionsInserted: number;
  rolesInserted: number;
  grantsInserted: number;
}

export function parseMatrix(csv: string): Matrix {
  const [header = [], ...rows] = csv
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => line.split(','));
  const roles = header.slice(3);
  const expected = Object.keys(TEMPLATE_ROLES);
  if (
    header.slice(0, 3).join() !== 'permission,module,sensitive' ||
    roles.join() !== expected.join()
  ) {
    throw new Error(
      `permission matrix header must be permission,module,sensitive,${expected.join()}`,
    );
  }
  const keys = new Set<string>();
  const permissions = rows.map((row, index) => {
    const permission = parseRow(row, roles, index + 2);
    if (keys.has(permission.key)) throw new Error(`line ${index + 2}: duplicate ${permission.key}`);
    keys.add(permission.key);
    return permission;
  });
  return { roles, permissions };
}

function parseRow(row: string[], roles: string[], line: number): MatrixPermission {
  const [key = '', module = '', sensitive = '', ...values] = row;
  const fail = (problem: string) => new Error(`line ${line}: ${problem}`);
  if (values.length !== roles.length) throw fail(`expected ${roles.length} role columns`);
  if (!KEY.test(key)) throw fail(`permission key ${key} is not module.resource.action`);
  if (key.split('.')[0] !== module) throw fail(`module ${module} does not match ${key}`);
  if (sensitive !== 'yes' && sensitive !== 'no') throw fail('sensitive must be yes or no');
  const cells: Record<string, MatrixSymbol> = {};
  values.forEach((value, column) => {
    if (value === '') return;
    if (!Object.hasOwn(SYMBOLS, value)) throw fail(`unknown scope symbol ${value}`);
    cells[roles[column] ?? ''] = value as MatrixSymbol;
  });
  return { key, module, sensitive: sensitive === 'yes', cells };
}

/** Runs in its own transaction on `client`. */
export async function seedMatrix(client: ClientBase, matrix: Matrix): Promise<SeedResult> {
  await client.query('BEGIN');
  try {
    const result = await seed(client, matrix);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function seed(client: ClientBase, matrix: Matrix): Promise<SeedResult> {
  const { permissions } = matrix;
  const permissionResult = await client.query<{ inserted: boolean }>(
    `INSERT INTO auth.permission (key, module, description, sensitive)
     SELECT key, module, key, sensitive FROM unnest($1::text[], $2::text[], $3::boolean[])
         AS input(key, module, sensitive)
     ON CONFLICT (key) DO UPDATE SET module = EXCLUDED.module, sensitive = EXCLUDED.sensitive
     RETURNING (xmax = 0) AS inserted`,
    [
      permissions.map((p) => p.key),
      permissions.map((p) => p.module),
      permissions.map((p) => p.sensitive),
    ],
  );
  const roleResult = await client.query(
    `INSERT INTO auth.role (tenant_id, key, name_fa, is_template)
     SELECT NULL, key, name_fa, true FROM unnest($1::text[], $2::text[]) AS input(key, name_fa)
     ON CONFLICT (tenant_id, key) DO NOTHING`,
    [matrix.roles, matrix.roles.map((role) => TEMPLATE_ROLES[role])],
  );
  const grants = permissions.flatMap((p) =>
    Object.entries(p.cells).map(([role, symbol]) => [role, p.key, ...SYMBOLS[symbol]] as const),
  );
  const grantResult = await client.query(
    `INSERT INTO auth.role_permission (role_id, permission_key, effect, default_scope)
     SELECT r.id, input.permission_key, input.effect, input.default_scope
       FROM unnest($1::text[], $2::text[], $3::auth.effect[], $4::auth.scope_type[])
            AS input(role_key, permission_key, effect, default_scope)
       JOIN auth.role r ON r.tenant_id IS NULL AND r.key = input.role_key
     ON CONFLICT (role_id, permission_key) DO NOTHING`,
    [0, 1, 2, 3].map((column) => grants.map((grant) => grant[column])),
  );
  return {
    permissionsInserted: permissionResult.rows.filter((row) => row.inserted).length,
    rolesInserted: roleResult.rowCount ?? 0,
    grantsInserted: grantResult.rowCount ?? 0,
  };
}
