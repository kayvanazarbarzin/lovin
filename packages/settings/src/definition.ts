// The shape of a setting definition (own file so key modules can use it without a cycle).
export type ValueType =
  'string' | 'int' | 'bool' | 'json' | 'duration' | 'url' | 'secret_ref' | 'enum';
export type Sensitivity = 'normal' | 'sensitive' | 'critical';

export interface SettingDefinition {
  key: string;
  valueType: ValueType;
  /** `global`: one value for the installation; `tenant`: one value per tenant. */
  scope: 'global' | 'tenant';
  /** `critical` values need a second approver before they become active. */
  sensitivity: Sensitivity;
  requiresRestart: boolean;
  /** Registered test hook run before activation, e.g. `channels.test_connection`. */
  testAction?: string;
  /** Needed in addition to admin.settings.change to change this key. */
  requiredPermission: string;
  /** `requiredPermission` alone lets its holder change this key, without admin.settings.change. */
  ownPermissionSuffices?: true;
  defaultValue?: unknown;
  /** Allowed values of an `enum` setting. */
  options?: readonly [string, ...string[]];
  labelFa: string;
}

/** Every permission (tenant-wide) a person needs to change, test or roll back this key. */
export function changePermissions(definition: SettingDefinition): string[] {
  const own = definition.requiredPermission;
  return definition.ownPermissionSuffices ? [own] : ['admin.settings.change', own];
}
