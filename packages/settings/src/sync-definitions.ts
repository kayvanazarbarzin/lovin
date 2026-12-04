// Writes the catalog into conf.definition (split from catalog.ts to keep it under the size limit).
import type { SettingDefinition } from './catalog.ts';

/** Upserts the definitions into conf.definition; required permissions must already be seeded. */
export async function syncDefinitions(
  db: { query(text: string, values: unknown[]): Promise<unknown> },
  definitions: readonly SettingDefinition[],
): Promise<void> {
  const rows = definitions.map((definition) => ({
    key: definition.key,
    namespace: definition.key.split('.')[0],
    value_type: definition.valueType,
    json_schema: definition.options ? { enum: definition.options } : null,
    scope: definition.scope,
    sensitivity: definition.sensitivity,
    requires_restart: definition.requiresRestart,
    test_action: definition.testAction ?? null,
    required_perm: definition.requiredPermission,
    default_value: definition.defaultValue ?? null,
    label_fa: definition.labelFa,
  }));
  await db.query(
    `INSERT INTO conf.definition
     SELECT * FROM jsonb_populate_recordset(NULL::conf.definition, $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET namespace = excluded.namespace,
       value_type = excluded.value_type, json_schema = excluded.json_schema, scope = excluded.scope,
       sensitivity = excluded.sensitivity, requires_restart = excluded.requires_restart,
       test_action = excluded.test_action, required_perm = excluded.required_perm,
       default_value = excluded.default_value, label_fa = excluded.label_fa`,
    [JSON.stringify(rows)],
  );
}
