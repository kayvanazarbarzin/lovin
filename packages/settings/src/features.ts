// Feature flags for P1/P2 features (T-501, PRD §4, E04.F4). A flag is a tenant `bool` setting
// `feature.<area>.<name>`, off by default, so the generic settings form gives it history, rollback,
// audit and `setting.changed.v1`. Each feature task adds its flag to the catalog with the feature;
// its API routes name the flag in `config.feature` and answer 404 while it is off.
import type { SettingDefinition } from './definition.ts';

export type FeatureKey = `feature.${string}.${string}`;

export function featureFlag(key: FeatureKey, labelFa: string): SettingDefinition {
  return {
    key,
    valueType: 'bool',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue: false,
    labelFa,
  };
}
